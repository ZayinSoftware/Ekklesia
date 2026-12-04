import {
  Button,
  ErrorState,
  Field,
  PageHeader,
  Panel,
  SelectMenu,
  Skeleton,
  SkeletonGroup,
} from "@ekklesia/ui";
import { type FormEvent, type ReactElement, useMemo, useState } from "react";
import {
  explainOwnAccess,
  type HostEffectiveAccess,
  type HostPermissionAccess,
  loadOwnAccess,
  loadPermissionCatalog,
} from "../access-protocol.js";
import { AccessListing, copyContext, explanationText, FilterChoice } from "./AccessListing.js";
import { refusalText } from "./access-copy.js";
import {
  ReviewLink,
  reviewTargetOf,
  useAccessEnvironment,
  useAccessFlags,
  useLatestRequest,
  useLoad,
} from "./access-shared.js";
import type { AccessFilter } from "./access-view.js";
import { isHolding } from "./access-view.js";
import { dashboardBack } from "./dashboard-back.js";

/**
 * `/account/access`: Your access (ADR 0092, ADR 0097 design §3.13). What the signed-in Account can
 * do, and why, from its own unrecorded routes. Personal, so it is in the account area (DESIGN.md §9.2),
 * needs no inspection permission, writes no inspection record, and has no control that changes
 * anything.
 *
 * "Can I…?" asks the Account's own explanation, anywhere or at one of its own scopes that has a label;
 * an unlabelled one is not offered, and shows only under Technical details.
 */

/** The Account's own scopes that have a label, for "Where": from its listing's sources and holdings
 * (design §1.5). */
function ownLabelledScopes(
  access: HostEffectiveAccess,
): readonly { scope: string; label: string }[] {
  const scopes = new Map<string, string>();
  for (const permission of access.permissions) {
    for (const line of [...permission.sources, ...permission.nearMisses.filter(isHolding)]) {
      if (line.scope.kind === "own" && line.scope.label !== undefined) {
        scopes.set(line.scope.id, line.scope.label);
      }
    }
  }
  return [...scopes.entries()]
    .map(([scope, label]) => ({ label, scope }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

const ANYWHERE = "";

function CanI(props: { readonly access: HostEffectiveAccess }): ReactElement {
  const environment = useAccessEnvironment();
  // An answer belongs to the question it was asked about: changing either choice abandons it.
  const request = useLatestRequest();
  const { busy } = request;
  const [permission, setPermission] = useState("");
  const [scope, setScope] = useState(ANYWHERE);
  const [answer, setAnswer] = useState<
    | {
        readonly kind: "answered";
        readonly explanation: HostPermissionAccess;
        readonly at: "anywhere" | "at-scope";
      }
    | { readonly kind: "failed"; readonly message: string }
    | undefined
  >(undefined);
  const scopes = useMemo(() => ownLabelledScopes(props.access), [props.access]);
  const permissions = useMemo(
    () =>
      props.access.permissions
        .filter((entry) => entry.description !== null)
        .map((entry) => ({ label: entry.description as string, value: entry.permission }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [props.access],
  );
  const context = copyContext("you", undefined, props.access)(environment);

  const check = async (event: FormEvent) => {
    event.preventDefault();
    if (permission === "" || busy) return;
    setAnswer(undefined);
    const at = scope === ANYWHERE ? "anywhere" : "at-scope";
    const result = await request.run((signal) =>
      explainOwnAccess(
        environment.config,
        permission,
        scope === ANYWHERE ? undefined : scope,
        signal,
      ),
    );
    if (result === undefined) return;
    setAnswer(
      result.ok
        ? { at, explanation: result.value, kind: "answered" }
        : { kind: "failed", message: refusalText(result.failure) },
    );
  };

  const explained =
    answer?.kind === "answered"
      ? explanationText(answer.explanation, context, answer.at)
      : undefined;
  return (
    <Panel description="Check whether you can do something, and why." title="Can I…?">
      <div className="ek-shell-access-stack">
        <form
          className="ek-shell-access-form ek-shell-access-form--row"
          data-testid="can-i"
          onSubmit={(event) => void check(event)}
        >
          <Field label="What you want to do">
            {(control) => (
              <SelectMenu
                {...control}
                data-testid="can-i-permission"
                onChange={(value) => {
                  request.cancel();
                  setPermission(value);
                  setAnswer(undefined);
                }}
                options={[{ label: "Choose something you want to do", value: "" }, ...permissions]}
                value={permission}
              />
            )}
          </Field>
          <Field label="Where">
            {(control) => (
              <SelectMenu
                {...control}
                data-testid="can-i-where"
                onChange={(value) => {
                  request.cancel();
                  setScope(value);
                  setAnswer(undefined);
                }}
                options={[
                  { label: "Anywhere", value: ANYWHERE },
                  ...scopes.map((entry) => ({ label: entry.label, value: entry.scope })),
                ]}
                value={scope}
              />
            )}
          </Field>
          <div className="ek-shell-access-form__submit">
            <Button
              data-testid="can-i-check"
              variant="primary"
              disabled={permission === "" || busy}
              type="submit"
            >
              Check
            </Button>
          </div>
        </form>
        <div aria-live="polite" className="ek-shell-access-answer" data-testid="can-i-answer">
          {explained === undefined ? (
            answer?.kind === "failed" ? (
              <p className="ek-shell-access-note">{answer.message}</p>
            ) : undefined
          ) : (
            <>
              <p className="ek-shell-access-answer__verdict">{explained.answer}</p>
              <ul className="ek-shell-access-entry__lines">
                {explained.reasons.map((reason) => (
                  <li dir="auto" key={reason}>
                    {reason}
                  </li>
                ))}
              </ul>
              {answer?.kind === "answered" ? (
                <ReviewLink target={reviewTargetOf(answer.explanation)} testId="can-i-review" />
              ) : undefined}
              {explained.hint === undefined ? undefined : (
                <p className="ek-shell-access-note">{explained.hint}</p>
              )}
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}

export function YourAccessPage(): ReactElement {
  const environment = useAccessEnvironment();
  const flags = useAccessFlags();
  const { config, history } = environment;
  const [filter, setFilter] = useState<AccessFilter>("can");
  const access = useLoad("own", (signal) => loadOwnAccess(config, signal));
  // The catalog names modules, for a viewer it admits (ADR 0097 §7); anyone else groups by module id.
  const catalogAllowed = flags.roles || flags.assignRoles || flags.manageGrants;
  const catalog = useLoad(catalogAllowed ? "catalog" : undefined, async (signal) => {
    const entries = await loadPermissionCatalog(config, signal);
    return new Map(entries.map((entry) => [entry.id, entry]));
  });
  return (
    <div className="ek-shell-access-page" data-testid="your-access">
      <PageHeader
        back={dashboardBack(history, {
          fallback: { kind: "account" },
          label: () => "Back to Account",
        })}
        description="What you can do here, and why."
        title="Your access"
      />
      {access.state.kind === "loading" || access.state.kind === "idle" ? (
        <SkeletonGroup label="Loading your access">
          <Skeleton shape="text" />
          <Skeleton shape="text" />
          <Skeleton shape="text" />
        </SkeletonGroup>
      ) : access.state.kind === "failed" ? (
        <ErrorState
          actions={
            <Button data-testid="your-access-retry" onClick={access.reload}>
              Try again
            </Button>
          }
          announce={false}
          description={refusalText(access.state.failure)}
          details={`Code: ${access.state.failure.code}`}
          title="Your access couldn't be shown"
        />
      ) : (
        <>
          <FilterChoice
            filters={["can", "limited"]}
            onChange={setFilter}
            value={filter}
            voice="you"
          />
          <AccessListing
            access={access.state.value}
            filter={filter}
            headingLevel={2}
            voice="you"
            {...(catalog.state.kind === "ready" ? { catalog: catalog.state.value } : {})}
          />
          <CanI access={access.state.value} />
        </>
      )}
    </div>
  );
}
