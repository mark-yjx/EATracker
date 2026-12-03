"""Reusable real-connection race harness; no endpoint or database behavior is mocked."""

from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from threading import Barrier

from sqlalchemy import event


def race_requests(runtime, actions):
    barrier = Barrier(len(actions))
    request_state = ContextVar("phase3_acceptance_race", default=None)

    def checkout(connection, record, proxy):
        state = request_state.get()
        if state is not None and state["pid"] is None:
            state["pid"] = connection.info.backend_pid
            barrier.wait(timeout=10)

    def invoke(index):
        state = {"pid": None}
        token = request_state.set(state)
        try:
            response = actions[index]()
            return {"index": index, "pid": state["pid"], "response": response}
        finally:
            request_state.reset(token)

    event.listen(runtime["engine"], "checkout", checkout)
    try:
        with ThreadPoolExecutor(max_workers=len(actions)) as pool:
            results = list(pool.map(invoke, range(len(actions))))
    finally:
        event.remove(runtime["engine"], "checkout", checkout)
    assert all(item["pid"] is not None for item in results)
    assert len({item["pid"] for item in results}) == len(actions)
    return results
