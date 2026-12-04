import { useId } from "react";

export function Badge(props: { readonly label: string }) {
  const id = useId();
  return <span id={id}>{props.label}</span>;
}
