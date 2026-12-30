"""Central logging configuration.

Every record carries a ``request_id`` attribute (``-`` outside a request), set
by the API's request-ID middleware through :data:`request_id_var`, so log lines
from one HTTP request can be correlated with the ``X-Request-ID`` the client saw.
"""

import contextvars
import logging

request_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("request_id", default="-")

_CONFIGURED = False


class RequestIdFilter(logging.Filter):
    """Attach the current request id to each record."""

    def filter(self, record: logging.LogRecord) -> bool:
        if not hasattr(record, "request_id"):
            record.request_id = request_id_var.get()
        return True


def setup_logging(level: int = logging.INFO) -> None:
    """Configure root logging once with a consistent format."""
    global _CONFIGURED
    if _CONFIGURED:
        return
    logging.basicConfig(
        level=level,
        format="%(asctime)s %(levelname)-8s [%(request_id)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    # Filters on a *handler* see records propagated from every logger.
    for handler in logging.getLogger().handlers:
        handler.addFilter(RequestIdFilter())
    _CONFIGURED = True
