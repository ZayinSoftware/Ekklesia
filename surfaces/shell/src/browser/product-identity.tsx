import type { CSSProperties, ReactElement } from "react";

/**
 * The product's own name and icon, the Dashboard's stand-ins until the church sets its own
 * (ADR 0144). Every use of either goes through `branding.ts`, which decides where they may show; this
 * is the only file in the shell that holds the product's name as words a person reads, and
 * `tests/product-name.test.tsx` keeps it so.
 */
export const PRODUCT_NAME = "Ekklesia";

/** The icon's four shapes, in a 100 by 100 box. The same outlines as `docs/assets/ekklesia-logo.svg`. */
export const PRODUCT_ICON_PATHS: readonly string[] = Object.freeze([
  "M46.41 24.59C46.4 18.91 44.19 13.25 40.3 9.13C36.31 4.91 30.75 2.52 24.96 2.52C18.84 2.53 12.77 5.17 8.38 9.48C3.92 13.85 1.32 19.79 1.31 25.97C1.3 31.96 3.72 37.53 7.94 41.77C12.18 46.04 17.82 48.52 23.83 48.53C30 48.54 35.89 45.84 40.03 41.29C44.05 36.87 46.42 30.57 46.41 24.59Z",
  "M99.99 24.33C99.99 19.91 99.26 13.72 97.67 9.75C95.63 4.66 91.78 1.91 86.26 1.9C80.97 1.9 70.02 4.99 64.14 7.05C56.77 9.63 48.9 12.9 48.9 21.82C48.91 30.07 56.45 36.72 63.43 40.86C69.63 44.55 80.6 48.41 87.29 48.41C93.26 48.42 96.72 45.43 98.22 39.66C99.18 35.95 99.99 28.48 99.99 24.33Z",
  "M50.41 63.57C50.44 56.86 45.68 54.04 39.54 53.07C34.84 52.32 27.5 51.79 22.78 51.79C15.58 51.8 9.52 53.07 5.16 59.24C1.56 64.34 0.03 72.01 0.03 78.29C0.03 82.5 0.68 87.53 2.49 91.27C4.63 95.69 8.2 98.11 13.16 98.13C21.07 98.16 31.48 92.8 37.64 87.23C43.71 81.75 50.38 70.95 50.41 63.57Z",
  "M99.38 73.84C99.39 67.67 96.95 61.77 92.68 57.35C88.39 52.9 82.62 50.27 76.42 50.26C69.98 50.26 63.74 53.04 59.17 57.63C54.58 62.22 51.82 68.45 51.8 74.89C51.79 81.11 54.38 86.88 58.79 91.2C63.23 95.55 69.15 98.11 75.35 98.1C81.68 98.09 87.75 95.39 92.21 90.89C96.72 86.34 99.37 80.2 99.38 73.84Z",
]);

/**
 * The product's icon, drawn in the colour of the text around it, so it follows the theme. Decorative
 * unless `label` names it: where its name shows beside it, the icon adds no words.
 */
export function ProductIcon(props: {
  readonly className?: string;
  readonly label?: string;
  readonly style?: CSSProperties;
  readonly testId?: string;
}): ReactElement {
  const drawing = {
    className:
      props.className === undefined
        ? "ek-shell-product-icon"
        : `ek-shell-product-icon ${props.className}`,
    "data-testid": props.testId,
    fill: "currentColor",
    focusable: "false",
    style: props.style,
    viewBox: "0 0 100 100",
  } as const;
  const shapes = PRODUCT_ICON_PATHS.map((path) => <path d={path} key={path} />);
  return props.label === undefined ? (
    <svg aria-hidden="true" {...drawing}>
      {shapes}
    </svg>
  ) : (
    <svg aria-label={props.label} role="img" {...drawing}>
      {shapes}
    </svg>
  );
}
