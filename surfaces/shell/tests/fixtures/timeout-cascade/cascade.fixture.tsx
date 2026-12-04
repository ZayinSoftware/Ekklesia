import { useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { act, beginSteps, endSteps } from "../../support/react-steps.js";

/**
 * Shaped like the shell's real test files: one module-level root and container shared by every test,
 * and a test that remounts that root by hand, as the test that timed out in CI did (issue #180).
 * Run only by `tests/react-steps.test.ts`, at a 300 ms limit.
 */

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function Screen({ label }: { readonly label: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  return <p data-testid="screen">{ready ? label : "loading"}</p>;
}

async function render(label: string): Promise<void> {
  await act(async () => {
    root.render(<Screen label={label} />);
  });
}

const screen = () => container.querySelector('[data-testid="screen"]')?.textContent;

beforeEach(() => {
  beginSteps();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await endSteps(() => root.unmount());
  container.remove();
});

it("times out in the middle of remounting the shared root", async () => {
  for (const label of ["one", "two", "three", "four", "five", "six"]) {
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await render(label);
    // Each pass takes longer than the whole limit allows, as on a starved runner.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  }
});

it("renders into its own root afterwards", async () => {
  await render("second");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
  expect(screen()).toBe("second");
});

it("still finds its own screen intact", async () => {
  await render("third");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
  expect(screen()).toBe("third");
});

it("and so does the one after that", async () => {
  await render("fourth");
  expect(screen()).toBe("fourth");
});
