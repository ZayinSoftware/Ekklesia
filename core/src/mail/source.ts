import type { MailProviderConfig } from "./config.js";
import { isValidMailDisplayName, MailError } from "./message.js";
import {
  deriveInternalMailNetworks,
  type MailAddressRules,
  type MailHostLookup,
  type MailNetwork,
} from "./outbound.js";
import type { MailProvider, MailSendResult } from "./provider.js";
import {
  createSmtpMailProvider,
  SMTP_DNS_TIMEOUT_MS,
  type SmtpTransportBounds,
} from "./smtp-provider.js";
import type { DashboardMailBlock, DashboardMailStore } from "./transitions.js";

/**
 * Which mail configuration the installation sends with (ADR 0102 §10, ADR 0107).
 *
 * - `host`: the operator's `SMTP_*` environment. It always wins (D4): Settings shows it as managed on
 *   the server and offers no form. Trusted, so no address rules apply to it (D5, D7).
 * - `dashboard`: the owner's settings in `mail.json`, used only while the transition protocol's gate
 *   allows it, and held to the outbound address rules (D7).
 * - `none`: neither. Mail is not configured, which is a complete, valid deployment.
 */
export type MailSource = "host" | "dashboard" | "none";

export interface DashboardMailProviderOptions {
  readonly store: Pick<DashboardMailStore, "authorize">;
  /**
   * The hosts the installation's own internal services are reached at: the database host from
   * `DATABASE_URL` and the object-storage endpoint's host. Dashboard mail never connects to them, or
   * to any network of this machine that holds them (D7).
   */
  readonly internalHosts: readonly string[];
  /**
   * The sender name to use when the settings set none: the installation's name. Used only when it is
   * a valid display name; otherwise, or when it can't be read, the message goes with the address
   * alone. A name never fails a send.
   */
  readonly senderName?: () => Promise<string | undefined>;
  /** Tests only. */
  readonly bounds?: Partial<SmtpTransportBounds>;
  readonly lookup?: MailHostLookup;
  readonly interfaces?: Parameters<typeof deriveInternalMailNetworks>[1]["interfaces"];
}

/**
 * The hosts the installation's own services are reached at, which Dashboard mail must never connect
 * to (ADR 0107, D7): the database host from `DATABASE_URL`, and the object-storage endpoint's host.
 * Read from the deployment's own configuration, never from an assumed subnet. The API and Doctor
 * both derive them here.
 */
export function mailInternalHosts(input: {
  readonly databaseUrl: string | undefined;
  readonly storageEndpoint: string | undefined;
}): readonly string[] {
  const hosts: string[] = [];
  const bare = (value: string): string => value.replace(/^\[(.*)\]$/u, "$1");
  if (input.databaseUrl !== undefined) {
    try {
      const url = new URL(input.databaseUrl);
      if (url.hostname !== "") {
        hosts.push(bare(url.hostname));
      }
      // libpq also takes `host` as a parameter: a socket directory, or a list of hosts.
      for (const value of url.searchParams.getAll("host")) {
        hosts.push(...value.split(",").map((entry) => entry.trim()));
      }
    } catch {
      // Not a URL: validated elsewhere, and nothing to add here.
    }
  }
  if (input.storageEndpoint !== undefined) {
    try {
      hosts.push(bare(new URL(input.storageEndpoint).hostname));
    } catch {
      // As above.
    }
  }
  return Object.freeze(hosts.filter((host) => host !== ""));
}

/** The rules Dashboard mail's connections are held to, derived afresh for each connection. */
export function createDashboardMailAddressRules(
  options: Pick<DashboardMailProviderOptions, "internalHosts" | "lookup" | "interfaces">,
): MailAddressRules {
  return Object.freeze({
    internalNetworks: (): Promise<readonly MailNetwork[]> =>
      deriveInternalMailNetworks(options.internalHosts, {
        timeoutMs: SMTP_DNS_TIMEOUT_MS,
        ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
        ...(options.interfaces === undefined ? {} : { interfaces: options.interfaces }),
      }),
  });
}

/** Why the Dashboard provider refused before connecting, for diagnostics. Never a value. */
const blockedMailErrors = new WeakMap<MailError, DashboardMailBlock>();

export function dashboardMailBlockOf(error: unknown): DashboardMailBlock | undefined {
  return error instanceof MailError ? blockedMailErrors.get(error) : undefined;
}

/** Dashboard mail's provider, with the one send the owner's test message uses. */
export interface DashboardMailProvider extends MailProvider {
  /**
   * Sends only with the settings at `revision`, the revision the attempt was recorded with. The gate
   * is passed afresh as for every send; if it authorizes any other revision (a change, a confirm, a
   * restore) the message is not sent, `MAIL_SETTINGS_CHANGED`, and a clear or block is
   * `MAIL_NOT_CONFIGURED` as for any send. Reauthorization never moves to a newer revision.
   */
  sendAtRevision(
    message: Parameters<MailProvider["send"]>[0],
    revision: string,
  ): Promise<MailSendResult>;
}

function blocked(reason: DashboardMailBlock): MailError {
  const error = new MailError("MAIL_NOT_CONFIGURED");
  blockedMailErrors.set(error, reason);
  return error;
}

async function fallbackSenderName(
  read: DashboardMailProviderOptions["senderName"],
): Promise<string | undefined> {
  if (read === undefined) {
    return undefined;
  }
  try {
    const name = await read();
    return isValidMailDisplayName(name) ? name : undefined;
  } catch {
    // The installation's name is decoration: a failure to read it never stops a message.
    return undefined;
  }
}

/**
 * The provider for Dashboard-configured mail. Every send and probe passes the gate afresh: nothing is
 * cached across them, so a change, a discard, a restore, or a replaced database takes effect on the
 * next message. Each one is its own bounded exchange on its own connection, held to the outbound
 * address rules.
 */
export function createDashboardMailProvider(
  options: DashboardMailProviderOptions,
): DashboardMailProvider {
  const addressRules = createDashboardMailAddressRules(options);

  async function providerFor(revision?: string): Promise<MailProvider> {
    const authorization = await options.store.authorize();
    if (!authorization.usable) {
      throw blocked(authorization.reason);
    }
    if (revision !== undefined && authorization.revision !== revision) {
      throw new MailError("MAIL_SETTINGS_CHANGED");
    }
    let config: MailProviderConfig = authorization.config;
    if (config.fromName === undefined) {
      const name = await fallbackSenderName(options.senderName);
      if (name !== undefined) {
        config = Object.freeze({ ...config, fromName: name });
      }
    }
    return createSmtpMailProvider(config, options.bounds ?? {}, {
      addressRules,
      ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
    });
  }

  return Object.freeze({
    async close(): Promise<void> {
      // Nothing is kept between exchanges.
    },
    async send(message: Parameters<MailProvider["send"]>[0]): Promise<MailSendResult> {
      const provider = await providerFor();
      try {
        return await provider.send(message);
      } finally {
        await provider.close();
      }
    },
    async sendAtRevision(
      message: Parameters<MailProvider["send"]>[0],
      revision: string,
    ): Promise<MailSendResult> {
      const provider = await providerFor(revision);
      try {
        return await provider.send(message);
      } finally {
        await provider.close();
      }
    },
    async verify(): Promise<void> {
      const provider = await providerFor();
      try {
        await provider.verify();
      } finally {
        await provider.close();
      }
    },
  });
}

export type ResolvedMailSource =
  | { readonly source: "host"; readonly provider: MailProvider }
  | { readonly source: "dashboard"; readonly provider: DashboardMailProvider }
  | { readonly source: "none"; readonly provider: undefined };

/**
 * The one place the source is chosen. Host configuration wins whenever it is present (D4); otherwise
 * Dashboard mail is offered whenever the mail directory is configured, and its gate decides each send.
 */
export function resolveMailSource(input: {
  readonly host: MailProviderConfig | undefined;
  readonly dashboard: DashboardMailProviderOptions | undefined;
}): ResolvedMailSource {
  if (input.host !== undefined) {
    return Object.freeze({ provider: createSmtpMailProvider(input.host), source: "host" });
  }
  if (input.dashboard !== undefined) {
    return Object.freeze({
      provider: createDashboardMailProvider(input.dashboard),
      source: "dashboard",
    });
  }
  return Object.freeze({ provider: undefined, source: "none" });
}
