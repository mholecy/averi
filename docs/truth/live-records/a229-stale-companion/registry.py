# run.sh's reading of idb's registry, and its restore. Usage: registry.py pid <state> <udid> | path <state> <udid>
#   | restore <state> <backup> <udid>
# restore puts back, from the backup, each OTHER simulator's entry that is missing or changed now, under idb's own lock
# (<state>.lock, created exclusively, as fb-idb's companion_set.py does), and says what it did. <udid>'s is left alone.
import json, os, sys, time

verb, state, *rest = sys.argv[1:]

def entries(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return []

if verb in ('pid', 'path'):
    print(next((e.get(verb) for e in entries(state) if e['udid'] == rest[0]), 'none'))
elif verb == 'restore':
    backup, udid = rest
    lock, deadline = state + '.lock', time.time() + 5
    while True:
        try:
            held = os.open(lock, os.O_CREAT | os.O_EXCL)
            break
        except FileExistsError:
            if time.time() > deadline:
                sys.exit('idb\'s registry stayed locked; compare it with the backup by hand')
            time.sleep(0.05)
    try:
        now = {e['udid']: e for e in entries(state)}
        lost = [e for e in entries(backup) if e['udid'] != udid and now.get(e['udid']) != e]
        if lost:
            now.update({e['udid']: e for e in lost})
            with open(state, 'w') as f:
                json.dump(sorted(now.values(), key=lambda e: e['udid']), f)
        print('restored: ' + ', '.join(e['udid'] for e in lost) if lost else 'other entries unchanged')
    finally:
        os.close(held)
        os.unlink(lock)
else:
    sys.exit(__doc__ or 'usage')
