import type {
  ModuleUiHostContext,
  ModuleUiLocation,
  ModuleUiNavigation,
} from "@ekklesia/module-ui-sdk";
import { Button, EmptyState, LoadingState, PageHeader, Panel } from "@ekklesia/ui";
import { type ReactElement, useCallback, useEffect, useState, useSyncExternalStore } from "react";

/**
 * The template's example screens. Deliberately small, and deliberately host-neutral: everything
 * comes from the host context, and no URL, origin, route, or global is hardcoded.
 *
 * The module declares two primary pages in its manifest (`navigation.pages`, manifest v9,
 * ADR 0063): **Records** and **About**. The Dashboard draws them in its sidebar beneath this
 * module, so the module renders no tab bar of its own — it renders whichever page the host says is
 * open (`context.navigation.location()`), and moves with `navigation.link()` and
 * `navigation.navigate()` instead of touching `window.history`. A record's own page,
 * `records/<id>`, lies beneath the Records page: a detail route, which needs no manifest entry.
 *
 * Presentation comes from the platform's shared elements and this module's own stylesheet
 * (`./styles.css`, declared through `defineModuleUi({ styles })`), so it matches every other
 * Ekklesia screen without copying a single colour value (ADR 0039, ADR 0040).
 */

interface ExampleRecord {
  readonly id: string;
  readonly value: string;
}

const NO_LOCATION: ModuleUiLocation = Object.freeze({ page: undefined, path: "" });

/** Where the host says this module is. A host without addressable pages — a standalone host —
 * supplies no navigation, and the module shows its landing view. */
function useModuleLocation(navigation: ModuleUiNavigation | undefined): ModuleUiLocation {
  const subscribe = useCallback(
    (listener: () => void) => navigation?.subscribe(listener) ?? (() => undefined),
    [navigation],
  );
  const read = useCallback(() => navigation?.location() ?? NO_LOCATION, [navigation]);
  return useSyncExternalStore(subscribe, read, read);
}

/** A link to one of this module's own pages: a real `<a>`, opened in place by the host. */
function ModuleLink(props: {
  readonly navigation: ModuleUiNavigation;
  readonly to: string;
  readonly children: string;
  readonly testId: string;
}): ReactElement {
  const link = props.navigation.link(props.to);
  return (
    <a className="example-link" data-testid={props.testId} href={link.href} onClick={link.onClick}>
      {props.children}
    </a>
  );
}

function useRecords(context: ModuleUiHostContext, enabled: boolean) {
  const [records, setRecords] = useState<readonly ExampleRecord[] | undefined>(undefined);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    // Relative to this module's own API root. Never `/api/v1/modules/example/records`: that prefix
    // is Ekklesia's private deployment detail, and building it here would make this artifact
    // unhostable by a standalone host (ADR 0022).
    void context.api
      .request("records")
      .then((response) => (response.ok ? response.json() : []))
      .then((body: unknown) => {
        if (!cancelled) {
          setRecords(
            Array.isArray(body)
              ? body.filter(
                  (record): record is ExampleRecord =>
                    typeof record === "object" &&
                    record !== null &&
                    typeof (record as ExampleRecord).id === "string" &&
                    typeof (record as ExampleRecord).value === "string",
                )
              : [],
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRecords([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [context.api, enabled]);
  return records;
}

export function ExampleApp({ context }: { readonly context: ModuleUiHostContext }): ReactElement {
  // Presentation-only gating. The server decides what actually happens; this only decides what the
  // viewer is offered. See docs/development/security.md.
  const canRead = context.permissions.has("example.records.read");
  const { navigation } = context;
  const location = useModuleLocation(navigation);
  const records = useRecords(context, canRead);

  if (!canRead) {
    return (
      <EmptyState
        description="Ask an administrator for the example.records.read permission."
        title="No access to example records"
      />
    );
  }

  if (navigation !== undefined && location.page === "about") {
    return (
      <div className="example-page" data-testid="example-about">
        <PageHeader description="How this example module is put together." title="About" />
        <Panel>
          <p className="example-text">
            This module declares two pages, Records and About, in its manifest. The Dashboard shows
            them in its own navigation, so the module never draws a tab bar of its own.
          </p>
        </Panel>
      </div>
    );
  }

  if (navigation !== undefined && location.page === "records") {
    const recordId = location.path.startsWith("records/")
      ? location.path.slice("records/".length)
      : undefined;
    if (recordId !== undefined) {
      const record = records?.find((candidate) => candidate.id === recordId);
      return (
        <div className="example-page" data-testid="example-record">
          <PageHeader
            back={{
              href: navigation.link("records").href,
              label: "Back to Records",
              onBack: () => navigation.navigate("records"),
            }}
            title="Record"
          />
          {records === undefined ? (
            <LoadingState label="Loading record…" />
          ) : record === undefined ? (
            <EmptyState description="It may have been removed." title="This record isn't here" />
          ) : (
            <Panel>
              <p className="example-text" data-testid="example-record-value">
                {record.value}
              </p>
            </Panel>
          )}
        </div>
      );
    }
    return (
      <div className="example-page" data-testid="example-records">
        <PageHeader description="Everything this module knows about." title="Records" />
        {records === undefined ? (
          <LoadingState label="Loading records…" />
        ) : records.length === 0 ? (
          <EmptyState
            description="Records appear here once there are any."
            title="No records yet"
          />
        ) : (
          <Panel>
            <ul className="example-list">
              {records.map((record) => (
                <li key={record.id}>
                  <ModuleLink
                    navigation={navigation}
                    testId={`example-record-link-${record.id}`}
                    to={`records/${encodeURIComponent(record.id)}`}
                  >
                    {record.value}
                  </ModuleLink>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </div>
    );
  }

  const settings = navigation?.settings;
  return (
    <Panel
      actions={
        settings === undefined ? undefined : (
          <Button data-testid="example-open-settings" onClick={() => settings.open()}>
            Settings
          </Button>
        )
      }
      description="Everything this module knows about."
      title="Example module UI"
    >
      {records === undefined ? (
        <LoadingState label="Loading records…" />
      ) : (
        <div className="example-summary" data-testid="example-home">
          <p className="example-summary__count" data-testid="record-count">
            {`${records.length} record(s)`}
          </p>
          {navigation === undefined ? undefined : (
            <ModuleLink navigation={navigation} testId="example-open-records" to="records">
              View records
            </ModuleLink>
          )}
        </div>
      )}
    </Panel>
  );
}
