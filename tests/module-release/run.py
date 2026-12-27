#!/usr/bin/env python3
"""Runs the module release tool's tests in several processes at once. Each test has its own fake GitHub
and repositories, and most of its time goes to the processes it starts. Every worker takes the next test
that nobody has taken, so none is left with the slow ones. Run by `scripts/test-module-release.sh`.

    python3 tests/module-release/run.py [WORKERS]
"""

from __future__ import annotations

import io
import multiprocessing
import os
import queue
import sys
import unittest
from collections.abc import Iterator
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODULES = ("test_release", "test_release_assets")


def names(suite: unittest.TestSuite) -> Iterator[str]:
    for entry in suite:
        if isinstance(entry, unittest.TestSuite):
            yield from names(entry)
        else:
            yield entry.id()


class Remaining(unittest.TestSuite):
    """The tests nobody has taken yet, each loaded when this worker takes it."""

    def __init__(self, waiting: multiprocessing.Queue) -> None:
        super().__init__()
        self.waiting = waiting

    def __iter__(self) -> Iterator[unittest.TestCase]:
        while (name := self.waiting.get()) is not None:
            yield from unittest.defaultTestLoader.loadTestsFromName(name)

    def _removeTestAtIndex(self, index: int) -> None:  # noqa: N802
        """Nothing to remove: no list of tests is kept (unittest's documented way to say so)."""


def work(waiting: multiprocessing.Queue, finished: multiprocessing.Queue) -> None:
    said = io.StringIO()
    result = unittest.TextTestRunner(stream=said).run(Remaining(waiting))
    finished.put((result.testsRun, "" if result.wasSuccessful() else said.getvalue()))


def main(argv: list[str]) -> int:
    sys.path.insert(0, str(HERE))
    tests = list(names(unittest.defaultTestLoader.loadTestsFromNames(MODULES)))
    if not tests or any("_FailedTest" in name for name in tests):
        print(f"The tests could not be loaded: {tests[:3]}", file=sys.stderr)
        return 1
    processes = multiprocessing.get_context("spawn")
    waiting, finished = processes.Queue(), processes.Queue()
    workers = [processes.Process(target=work, args=(waiting, finished))
               for _ in range(int(argv[0]) if argv else os.cpu_count() or 2)]
    for entry in [*tests, *[None] * len(workers)]:
        waiting.put(entry)
    for worker in workers:
        worker.start()
    ran, failed, reports = 0, False, 0
    while reports < len(workers):
        try:
            count, failures = finished.get(timeout=5)
        except queue.Empty:
            if any(worker.is_alive() for worker in workers):
                continue
            break  # A worker died without a report: its tests are missing from the count.
        reports += 1
        ran += count
        if failures:
            failed = True
            print(failures, file=sys.stderr)
    for worker in workers:
        worker.terminate()
        worker.join()
    passed = not failed and ran == len(tests)
    print(f"Module release tool: ran {ran} of {len(tests)} tests in {len(workers)} processes; "
          f"{'all passed' if passed else 'NOT all passed'}.")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
