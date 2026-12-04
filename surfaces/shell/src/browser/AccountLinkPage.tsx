import { PageHeader, Panel } from "@ekklesia/ui";
import type { ReactElement } from "react";
import { accountStatusFromSearch, accountStatusSearch } from "../dashboard-routes.js";
import { VisibleAccountId } from "./AccountIdentifier.js";
import { dashboardBack } from "./dashboard-back.js";
import { DashboardLink } from "./DashboardLink.js";
import type { HostHistory } from "./host-history.js";
import type { SettingsPage } from "./settings-catalog.js";

/**
 * A link to an Account's details or access that opens no Account (ADR 0100 §8, step 273c).
 *
 * - **An older link** carried an identifier that isn't plain in a plain path segment, as the shell
 *   wrote them before. Reading it as an Account could open the wrong one, so it opens nothing. When
 *   one percent-decoding gives a valid identifier, the page shows it safely (ADR 0099 decision 7)
 *   and offers that Account's current link, which only the person's own choice follows.
 * - **A link that isn't valid** names no identifier: an encoded segment that isn't one, or an older
 *   link that decodes to none. It says so, and guesses nothing.
 *
 * It asks the server nothing, so it says nothing about whether the Account exists; the page it
 * offers is admitted, read, and recorded as any other. It changes no address until a link is chosen.
 */
export function AccountLinkPage(props: {
  readonly history: HostHistory;
  readonly page: Extract<SettingsPage, { readonly kind: "account-link" }>;
}): ReactElement {
  const { history, page } = props;
  const back =
    page.page === "account-details"
      ? dashboardBack(history, {
          fallback: { kind: "settings-section", section: "accounts" },
          label: () => "Back to Accounts",
        })
      : dashboardBack(history, {
          fallback: { kind: "settings-section", section: "access" },
          label: () => "Back to Roles & Access",
        });
  const named = page.reason === "older" ? page.accountId : undefined;
  if (named === undefined) {
    return (
      <div className="ek-shell-access-page" data-testid="account-link-invalid">
        <PageHeader back={back} title="This link isn't valid" />
        <Panel>
          <p className="ek-shell-access-note" data-testid="account-link-invalid-text">
            {page.reason === "older"
              ? "It uses an older format, and doesn't name an Account."
              : "It doesn't name an Account."}
          </p>
        </Panel>
      </div>
    );
  }
  return (
    <div className="ek-shell-access-page" data-testid="account-link-older">
      <PageHeader back={back} title="This link uses an older format" />
      <Panel>
        <p className="ek-shell-access-note" data-testid="account-link-older-text">
          It doesn't open an Account by itself. It names the Account with this ID:
        </p>
        <p>
          <code className="ek-copy-field__value ek-shell-account-id-value">
            <VisibleAccountId data-testid="account-link-id" value={named} />
          </code>
        </p>
        <div className="ek-shell-account-link-actions">
          <DashboardLink
            data-testid="account-link-open"
            history={history}
            to={{ accountId: named, kind: page.page }}
            {...(page.page === "account-details"
              ? { search: accountStatusSearch(accountStatusFromSearch(history.search())) }
              : {})}
            variant="action"
          >
            Open this Account
          </DashboardLink>
        </div>
      </Panel>
    </div>
  );
}
