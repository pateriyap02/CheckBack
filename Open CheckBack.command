#!/bin/zsh
cd "${0:A:h}"
if ! curl -fsS http://127.0.0.1:8765/api/state >/dev/null 2>&1; then
  .venv/bin/python -m uvicorn server:app --host 127.0.0.1 --port 8765 --no-access-log &
  server_pid=$!
  for n in {1..60}; do
    kill -0 $server_pid 2>/dev/null || exit 1
    curl -fsS http://127.0.0.1:8765/api/state >/dev/null 2>&1 && break
    sleep .5
  done
fi
open http://127.0.0.1:8765/
if [[ -n "$server_pid" ]]; then wait $server_pid; fi
