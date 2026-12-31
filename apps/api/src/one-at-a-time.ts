/** Runs each piece of work after the one before it, whatever became of that one: finding something so, recording
 * a request and making it are then one step, and nobody else's comes between them. Only for a process that is the
 * only one that asks. */
export function createTurns(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const turn = last.then(work);
    last = turn.catch(() => undefined);
    return turn;
  };
}
