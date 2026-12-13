#!/usr/bin/python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""ENG-36 Linux launcher: run one project command under Landlock (and, when asked, a seccomp network filter).

Usage:
  isolation-linux.py --probe
  isolation-linux.py MODE ROOT NETWORK TMPDIR [--ro PATH]... [--rw PATH]... -- COMMAND [ARGS...]

MODE is read|write (the workspace), NETWORK is deny|allow. Everything outside the allowed paths - /proc (the
engine's environment and memory), the home directory, other projects - is denied to the command and every
descendant. Any failure exits 125 before the command starts: there is no unprotected fallback.
"""
import ctypes
import os
import platform
import sys

libc = ctypes.CDLL(None, use_errno=True)
CREATE, ADD, RESTRICT = 444, 445, 446  # Landlock syscall numbers, identical on x86_64 and aarch64
EXEC, WRITE, READ, READ_DIR = 1, 2, 4, 8
FS_V1 = (1 << 13) - 1
REFER, TRUNCATE = 1 << 13, 1 << 14
READ_TREE = EXEC | READ | READ_DIR
RUNTIME_READ = ('/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/etc', '/opt', '/nix/store')
DEVICES = (('/dev/null', READ | WRITE), ('/dev/zero', READ), ('/dev/random', READ), ('/dev/urandom', READ))
REFUSED = 125


class Ruleset(ctypes.Structure):
    _fields_ = [('handled_access_fs', ctypes.c_uint64)]


class PathBeneath(ctypes.Structure):
    _pack_ = 1
    _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]


class Filter(ctypes.Structure):
    _fields_ = [('code', ctypes.c_ushort), ('jt', ctypes.c_ubyte), ('jf', ctypes.c_ubyte), ('k', ctypes.c_uint32)]


class FilterProgram(ctypes.Structure):
    _fields_ = [('length', ctypes.c_ushort), ('filters', ctypes.POINTER(Filter))]


def call(number, *args):
    result = libc.syscall(number, *args)
    if result < 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))
    return result


def landlock_abi():
    return call(CREATE, 0, 0, 1)  # LANDLOCK_CREATE_RULESET_VERSION


def x86_64():
    return platform.machine().lower() in ('x86_64', 'amd64')


def deny_network():
    # x86_64 only: the arch check fails closed before any syscall number is compared; x32 is rejected.
    if not x86_64():
        raise RuntimeError('the network filter requires x86_64')
    audit_x86_64 = 0xc000003e
    deny = 0x00050000 | 1  # SECCOMP_RET_ERRNO | EPERM
    allow = 0x7fff0000
    rules = [Filter(0x20, 0, 0, 4), Filter(0x15, 1, 0, audit_x86_64), Filter(0x06, 0, 0, deny),
             Filter(0x20, 0, 0, 0), Filter(0x45, 0, 1, 0x40000000), Filter(0x06, 0, 0, deny)]
    # socket, connect, accept, sendto, recvfrom, sendmsg, recvmsg, bind, listen, setpgid, setsid, unshare,
    # accept4, recvmmsg, setns, sendmmsg, io_uring_setup/enter/register, pidfd_getfd. socketpair stays allowed:
    # libuv needs it for subprocess stdio (measured on the research profile).
    for number in (41, 42, 43, 44, 45, 46, 47, 49, 50, 109, 112, 272, 288, 299, 307, 308, 425, 426, 427, 438):
        rules.extend((Filter(0x15, 0, 1, number), Filter(0x06, 0, 0, deny)))
    rules.append(Filter(0x06, 0, 0, allow))
    array = (Filter * len(rules))(*rules)
    program = FilterProgram(len(rules), array)
    if libc.prctl(22, 2, ctypes.byref(program), 0, 0) != 0:  # PR_SET_SECCOMP, SECCOMP_MODE_FILTER
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))


def restrict(mode, root, tmp, ro, rw):
    version = landlock_abi()
    if version < 3:
        raise RuntimeError('Landlock ABI 3 or newer is required (found %d)' % version)
    handled = FS_V1 | REFER | TRUNCATE
    ruleset = Ruleset(handled)
    fd = call(CREATE, ctypes.byref(ruleset), ctypes.sizeof(ruleset), 0)
    try:
        def allow(p, rights):
            pathfd = os.open(p, os.O_PATH | os.O_CLOEXEC)
            try:
                call(ADD, fd, 1, ctypes.byref(PathBeneath(rights & handled, pathfd)), 0)
            finally:
                os.close(pathfd)
        for p in RUNTIME_READ:
            if os.path.isdir(p):
                allow(p, READ_TREE)
        for p, rights in DEVICES:
            if os.path.exists(p):
                allow(p, rights)
        for p in ro:
            allow(p, READ_TREE)
        for p in rw:
            allow(p, handled)
        allow(tmp, handled)
        allow(root, handled if mode == 'write' else READ_TREE)
        if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
            err = ctypes.get_errno()
            raise OSError(err, os.strerror(err))
        call(RESTRICT, fd, 0)
    finally:
        os.close(fd)


def directory(p, what):
    real = os.path.realpath(p)
    if not os.path.isabs(p) or not os.path.isdir(real) or real == '/':
        raise RuntimeError('invalid %s: %s' % (what, p))
    return real


def main(argv):
    if argv == ['--probe']:
        abi = landlock_abi()
        print('{"landlock": %d, "network_filter": %s}' % (abi, 'true' if x86_64() else 'false'))
        return 0
    if '--' not in argv or len(argv) < 6:
        raise RuntimeError('usage: MODE ROOT NETWORK TMPDIR [--ro P]... [--rw P]... -- COMMAND...')
    split = argv.index('--')
    head, command = argv[:split], argv[split + 1:]
    if len(head) < 4 or not command:
        raise RuntimeError('missing launch arguments')
    mode, root, network, tmp = head[:4]
    if mode not in ('read', 'write') or network not in ('deny', 'allow'):
        raise RuntimeError('invalid mode or network policy')
    root, tmp = directory(root, 'workspace'), directory(tmp, 'temporary directory')
    ro, rw, rest = [], [], head[4:]
    if len(rest) % 2:
        raise RuntimeError('unpaired path option')
    for flag, value in zip(rest[::2], rest[1::2]):
        if flag not in ('--ro', '--rw'):
            raise RuntimeError('unknown option %s' % flag)
        (ro if flag == '--ro' else rw).append(directory(value, 'path'))
    restrict(mode, root, tmp, ro, rw)
    if network == 'deny':
        deny_network()
    os.closerange(3, 1 << 20)  # no inherited descriptor (an engine socket, a log) crosses the boundary
    try:
        # The environment was scrubbed by the engine before this launcher started.
        os.execvp(command[0], command)
    except OSError as error:  # the boundary is in place; this is the command itself failing to start
        sys.stderr.write('%s: %s\n' % (command[0], error.strerror))
        os._exit(127)


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as error:  # every failure before exec is a refusal, never a fallback
        sys.stderr.write('Reckon isolation refused to start the command: %s\n' % error)
        sys.exit(REFUSED)
