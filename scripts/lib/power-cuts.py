"""Power cuts for scripts/test-update-power-cuts.sh: a disk that remembers every write and every flush,
and what is left of it when the power goes at any moment.

  power-cuts.py serve <image> <log> <mountpoint>
      Serves the image as <mountpoint>/disk.img, for a loop device. Every write is logged as it is done,
      and every flush. It speaks the kernel's FUSE protocol itself, so it needs nothing but Python and root.

  power-cuts.py cut <run directory> <driver> <cuts> <seed>
      Makes that many disks from <run>/start.img and <run>/writes.log, each as a power cut leaves it, lets
      <driver> do on each what the server does as it starts, and checks what is there then. It prints a
      table and one line `damaged: <n>`.

What a disk may lose at a cut is what was written after its last flush. So each cut keeps everything up
to that flush, and none, half, most or all of the rest, picked at random and in no order.
"""

import collections
import concurrent.futures
import ctypes
import errno
import os
import random
import struct
import subprocess
import sys
import threading

RECORD = struct.Struct("<cQI")  # kind (W or F), offset, length; a write's bytes follow
MOST = 1 << 20  # the largest write the kernel may send at once


def serve(image, log_path, mountpoint):
    size = os.path.getsize(image)
    disk = os.open(image, os.O_RDWR)
    log = os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    fuse = os.open("/dev/fuse", os.O_RDWR)
    libc = ctypes.CDLL(None, use_errno=True)
    options = f"fd={fuse},rootmode=40000,user_id=0,group_id=0,allow_other,max_read={MOST}"
    if libc.mount(b"power-cuts", mountpoint.encode(), b"fuse.power-cuts", 6, options.encode()) != 0:
        raise OSError(ctypes.get_errno(), "mount")
    nanoseconds = 0

    def attributes(node):
        # inode, size, blocks, three times, their nanoseconds, mode, links, owner, group, device, block size
        directory = node == 1
        return struct.pack(
            "<6Q10I",
            node,
            0 if directory else size,
            0 if directory else size // 512,
            0, 0, 0, nanoseconds, nanoseconds, nanoseconds,
            0o040755 if directory else 0o100600,
            2 if directory else 1,
            0, 0, 0, 4096, 0,
        )

    def answer(unique, body=b"", error=0):
        try:
            os.write(fuse, struct.pack("<IiQ", 16 + len(body), -error, unique) + body)
        except OSError as problem:
            if problem.errno != errno.ENOENT:  # the kernel no longer waits for it
                raise

    while True:
        try:
            request = os.read(fuse, MOST + 4096)
        except OSError as problem:
            if problem.errno == errno.ENODEV:  # unmounted
                return
            if problem.errno in (errno.EINTR, errno.EAGAIN, errno.ENOENT):
                continue
            raise
        _, operation, unique, node = struct.unpack_from("<IIQQ", request)
        if operation in (2, 36, 42):  # FORGET, INTERRUPT, BATCH_FORGET: never answered
            continue
        if operation == 26:  # INIT: writes of up to MOST bytes
            major, minor, readahead = struct.unpack_from("<III", request, 40)
            answer(unique, struct.pack("<IIIIHHIIHHII6I", 7, min(minor, 31), readahead, 1 << 5 | 1 << 22,
                                       16, 12, MOST, 1, MOST // 4096, 0, 0, 0, 0, 0, 0, 0, 0, 0))
        elif operation == 1:  # LOOKUP
            if request[40:].split(b"\0")[0] == b"disk.img":
                answer(unique, struct.pack("<4Q2I", 2, 0, 3600, 3600, 0, 0) + attributes(2))
            else:
                answer(unique, error=errno.ENOENT)
        elif operation in (3, 4):  # GETATTR, SETATTR
            answer(unique, struct.pack("<QII", 3600, 0, 0) + attributes(node))
        elif operation in (14, 27):  # OPEN, OPENDIR: past the kernel's own cache
            answer(unique, struct.pack("<QII", 0, 1 if operation == 14 else 0, 0))
        elif operation == 15:  # READ
            _, offset, length = struct.unpack_from("<QQI", request, 40)
            answer(unique, os.pread(disk, length, offset))
        elif operation == 16:  # WRITE
            _, offset, length = struct.unpack_from("<QQI", request, 40)
            data = request[80:80 + length]
            os.pwrite(disk, data, offset)
            os.write(log, RECORD.pack(b"W", offset, length) + data)
            answer(unique, struct.pack("<II", length, 0))
        elif operation == 20:  # FSYNC
            os.write(log, RECORD.pack(b"F", 0, 0))
            answer(unique)
        elif operation == 17:  # STATFS
            answer(unique, struct.pack("<5Q4I6I", 0, 0, 0, 0, 0, 4096, 255, 4096, 0, 0, 0, 0, 0, 0, 0))
        elif operation in (18, 25, 28, 29, 34, 38):  # RELEASE, FLUSH, READDIR, RELEASEDIR, ACCESS, DESTROY
            answer(unique)
        else:
            answer(unique, error=errno.ENOSYS)


def run(*command):
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout


def cut(directory, driver, cuts, seed):
    chance = random.Random(seed)
    with open(f"{directory}/writes.log", "rb") as file:
        log = file.read()
    events, at = [], 0
    while at + RECORD.size <= len(log):
        kind, offset, length = RECORD.unpack_from(log, at)
        events.append((at, kind, offset, length))
        at += RECORD.size + length
    with open(f"{directory}/marks") as file:
        marks = [(int(line.split()[0]), line.split()[1]) for line in file]
    where = {name: position for position, name in marks}
    with open(f"{directory}/before.digest") as file:
        before = file.read()
    with open(f"{directory}/before.contents") as file:
        contents = file.read()

    # All over the run, and more of them close to where the journal is written.
    points = set()
    for position, _ in marks:
        near = min(range(len(events)), key=lambda index: abs(events[index][0] - position))
        for _ in range(max(1, cuts // (3 * len(marks)))):
            points.add(max(1, min(len(events) - 1, near + chance.randint(-12, 12))))
    while len(points) < cuts:
        points.add(chance.randint(1, len(events) - 1))

    durable = f"{directory}/start.img"
    room = threading.Semaphore(6)

    def write(disk, index):
        start, kind, offset, length = events[index]
        if kind == b"W":
            disk.seek(offset)
            disk.write(log[start + RECORD.size:start + RECORD.size + length])

    def disks():
        applied = 0
        for number, point in enumerate(sorted(points)):
            flushes = [index for index in range(applied, point) if events[index][1] == b"F"]
            if flushes:
                with open(durable, "r+b") as disk:
                    for index in range(applied, flushes[-1]):
                        write(disk, index)
                applied = flushes[-1] + 1
            room.acquire()
            image = f"{directory}/cut-{number}.img"
            run("cp", "--sparse=always", durable, image)
            keep = chance.choice([0.0, 0.5, 0.9, 1.0])
            with open(image, "r+b") as disk:
                for index in range(applied, point):
                    if chance.random() < keep:
                        write(disk, index)
            yield number, events[point][0], image, keep

    def check(number, position, image, keep):
        phase = ([name for start, name in marks if start <= position] or ["start"])[-1]
        mount = f"{directory}/cut-{number}"
        name = f"{os.path.basename(directory)}-{number}"
        decided = position >= where.get("decided", len(log) + 1)
        found, problem = "nothing", ""
        try:
            os.makedirs(mount, exist_ok=True)
            # Copies of one XFS share its identifier, and only one with it may be mounted.
            nouuid = ",nouuid" if run("blkid", "-o", "value", "-s", "TYPE", image).strip() == "xfs" else ""
            run("mount", "-o", f"loop{nouuid}", image, mount)
            found = run("bash", driver, mount, "resume", name).strip()
            if found == "new" or (found == "untouched" and decided):
                state = run("bash", driver, mount, "contents", name)
                if "migration|0003" not in state:
                    problem = "the new version's change is missing"
                elif position >= where.get("entered", len(log) + 1) and "entered|42" not in state:
                    problem = "what was entered after the decision is missing"
            elif run("bash", driver, mount, "digest", name) != before:
                problem = "the database's files, or the settings, are not those from before the update"
            elif position > where.get("dropped", len(log) + 1):
                problem = "it went back after the decision"
            elif number % 4 == 0 and run("bash", driver, mount, "contents", name) != contents:
                problem = "what the database holds is not what it held before the update"
        except subprocess.CalledProcessError as error:
            problem = f"failed: {(error.stderr or error.stdout or '').strip()[-300:]}"
        finally:
            subprocess.run(["bash", driver, mount, "clear", name], capture_output=True)
            subprocess.run(["umount", mount], capture_output=True)
            os.remove(image)
            room.release()
        return number, phase, keep, found, problem

    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        results = [done.result() for done in [pool.submit(check, *disk) for disk in disks()]]
    print(f"{os.path.basename(directory)}: {len(results)} power cuts in {len(events)} writes and flushes")
    table = collections.Counter((phase, found, bool(problem)) for _, phase, _, found, problem in results)
    for _, phase in [(0, "start"), *marks]:
        for (at_phase, found, bad), count in sorted(table.items()):
            if at_phase == phase:
                print(f"  cut after {phase:<9} the server has {found:<9} {count:>3} {'DAMAGED' if bad else 'right'}")
    for number, phase, keep, _, problem in results:
        if problem:
            print(f"  cut {number}, after {phase}, {keep:.0%} of what was not flushed kept: {problem}")
    print(f"damaged: {sum(1 for result in results if result[4])}")


if sys.argv[1:2] == ["serve"] and len(sys.argv) == 5:
    serve(*sys.argv[2:])
elif sys.argv[1:2] == ["cut"] and len(sys.argv) == 6:
    cut(sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5]))
else:
    sys.exit(__doc__)
