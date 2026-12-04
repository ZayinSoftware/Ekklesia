/**
 * The module runtime's account event services, as the API process composes them (ADR 0075 §3;
 * plan task 11): the dispatcher that delivers account events to running modules, and the status
 * lookup their runtime contexts receive. A narrow facade, like the audit sealer's: the snapshot
 * reader, the consumer's cursor, and the delivery transitions stay Core-internal and unexported.
 */
export { createAccountStatusLookup } from "../events/account-status.js";
export {
  type EventDispatcher,
  type EventDispatcherOptions,
  type EventDispatcherPass,
  startEventDispatcher as startAccountEventDispatcher,
} from "../events/dispatcher.js";
