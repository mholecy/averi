/**
 * Runs fb-idb's CLI in one process, one JSON request per stdin line (ADR 0032). Replies go out on fd 3, so a stray
 * print cannot corrupt them; `got` tells the host the CLI may have seen the request. `sys.path[0]` is replaced before
 * any other import, so nothing loads from averi's cwd. A string, not a `.py` file: tsc copies none into `dist/`.
 */
export const IDB_HELPER_SCRIPT = String.raw`
import sys, os
if sys.path and sys.path[0] == '':
    sys.path[0] = os.path.dirname(os.path.realpath(sys.argv[1]))
argv0 = sys.argv[1]
import asyncio, base64, io, json, logging, traceback
proto = os.fdopen(3, 'w', encoding='utf-8', buffering=1)
def b64(buf):
    return base64.b64encode(buf.getvalue()).decode('ascii')
def reply(obj):
    proto.write(json.dumps(obj) + '\n')
    proto.flush()
from idb.cli.main import gen_main
sys.argv = [argv0]
reply({'ready': os.getpid()})
real_out, real_err = sys.stdout, sys.stderr
for line in sys.stdin:
    req = json.loads(line)
    reply({'got': req['id']})
    out_b, err_b = io.BytesIO(), io.BytesIO()
    out = io.TextIOWrapper(out_b, encoding=real_out.encoding, errors=real_out.errors, write_through=True)
    err = io.TextIOWrapper(err_b, encoding=real_err.encoding, errors=real_err.errors, write_through=True)
    handlers = [h for h in logging.getLogger().handlers if isinstance(h, logging.StreamHandler)]
    saved = [h.setStream(err) for h in handlers]
    sys.stdout, sys.stderr = out, err
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        code = loop.run_until_complete(gen_main(req['argv']))
    except SystemExit as e:
        code = e.code
    except BaseException:
        traceback.print_exc()
        code = 1
    finally:
        try:
            loop.close()
        except BaseException:
            pass
        asyncio.set_event_loop(None)
        sys.stdout, sys.stderr = real_out, real_err
        for h, s in zip(handlers, saved):
            h.setStream(s)
    if code is None:
        code = 0
    elif isinstance(code, int):
        code = code & 0xff
    else:
        err.write(str(code) + '\n')
        code = 1
    for s in (out, err):
        try:
            s.flush()
        except BaseException:
            pass
    reply({'id': req['id'], 'code': code, 'stdout': b64(out_b), 'stderr': b64(err_b)})
`;
