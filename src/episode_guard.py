"""Linux watchdog for a single Node rollout. Its pipe carries event-loop heartbeats."""
import os, select, signal, sys, time
from pathlib import Path

def send(fd, sig):
    try:
        signal.pidfd_send_signal(fd, sig)
    except ProcessLookupError:
        pass

def guard(parent, server_dir, heartbeat=180, maximum=3600):
    if os.getppid() != parent:
        return
    node = os.pidfd_open(parent)
    if os.getppid() != parent:
        return
    start = beat = time.monotonic()
    java = None
    while True:
        now = time.monotonic()
        remaining = min(beat + heartbeat, start + maximum) - now
        if remaining <= 0:
            reason = 'episode deadline' if now-start >= maximum else 'event loop unresponsive'
            print(f'[episode guard] timeout: {reason}', file=sys.stderr, flush=True)
            send(node, signal.SIGTERM)
            if not select.select([node], [], [], 5)[0]:
                send(node, signal.SIGKILL)
            break
        ready = select.select([node, 0], [], [], remaining)[0]
        if node in ready:
            break
        if 0 in ready:
            if not os.read(0, 4096):
                break
            beat = time.monotonic()
            if java is None:
                try:
                    children=Path(f'/proc/{parent}/task/{parent}/children').read_text().split()
                except FileNotFoundError:
                    break
                for child in children:
                    path=Path('/proc')/child
                    try:
                        fd=os.pidfd_open(int(child))
                    except ProcessLookupError:
                        continue
                    try:
                        if (path/'comm').read_text().strip()=='java' and (path/'cwd').resolve()==server_dir:
                            java=fd
                            break
                    except FileNotFoundError:
                        pass
                    os.close(fd)
    if java is not None:
        send(java,signal.SIGTERM)
        if not select.select([java],[],[],5)[0]:
            send(java,signal.SIGKILL)

if __name__=='__main__':
    guard(int(sys.argv[1]),Path(sys.argv[2]).resolve())
