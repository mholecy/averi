# run.sh's reading of idb's registry, and its restore. Usage: registry.py pid|path <state> <udid>
#   | restore <state> <backup> <udid>
# restore looks at every OTHER simulator's entry of the backup. One that exists now is never touched, changed or not: it
# is newer. One that is missing goes back only when its companion still answers a connect; else it is printed. Written
# under idb's own lock (<state>.lock, created exclusively, as fb-idb's companion_set.py does). Exit 1: not done.
import json, os, socket, sys, time

def entries(path):
    try:
        with open(path) as f:
            text = f.read()
    except FileNotFoundError:
        return []
    try:
        return json.loads(text) if text.strip() else []
    except json.JSONDecodeError:
        sys.exit(f'{os.path.basename(path)} is no JSON; left as it is')

def answers(entry):
    try:
        if 'path' in entry:
            s = socket.socket(socket.AF_UNIX)
            s.settimeout(1)
            s.connect(entry['path'])
        else:
            s = socket.create_connection((entry['host'], entry['port']), timeout=1)
        s.close()
        return True
    except OSError:
        return False

def restore(state, backup, udid):
    before = [e for e in entries(backup) if e['udid'] != udid]
    there = {e['udid']: e for e in entries(state)}
    # Asked before the lock is held: idb's clients wait 3 s for it.
    alive = {e['udid'] for e in before if e['udid'] not in there and answers(e)}
    lock, deadline = state + '.lock', time.time() + 5
    while True:
        try:
            held = os.open(lock, os.O_CREAT | os.O_EXCL)
            break
        except FileExistsError:
            if time.time() > deadline:
                sys.exit("idb's registry stayed locked")
            time.sleep(0.05)
    try:
        now = {e['udid']: e for e in entries(state)}
        back = [e for e in before if e['udid'] not in now and e['udid'] in alive]
        if back:
            with open(state, 'w') as f:
                json.dump(sorted([*now.values(), *back], key=lambda e: e['udid']), f)
    finally:
        os.close(held)
        os.unlink(lock)
    said = []
    for e in before:
        if e in back:
            said.append(f"{e['udid']}: lost since the start, put back")
        elif e['udid'] not in now:
            said.append(f"{e['udid']}: missing now, its companion does not answer, left out: {json.dumps(e)}")
        elif now[e['udid']] != e:
            said.append(f"{e['udid']}: changed since the start, left as it is: {json.dumps(now[e['udid']])}, was {json.dumps(e)}")
    print('\n'.join(said) or 'other entries unchanged')

verb, state, *rest = sys.argv[1:]
if verb == 'restore':
    restore(state, *rest)
else:
    print(next((e.get(verb) for e in entries(state) if e['udid'] == rest[0]), 'none'))
