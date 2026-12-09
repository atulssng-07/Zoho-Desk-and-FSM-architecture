"""
Thin wrapper around the ERPNext (Frappe) REST API.
"""

import json
from collections.abc import Iterator

import requests
from django.conf import settings
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry


class ErpnextError(Exception):
    """ERPNext could not be reached or refused the request."""


class ErpnextClient:
    def __init__(self, url: str, api_key: str, api_secret: str, timeout: int = 30, page_size: int = 200):
        self.url = (url or "").rstrip("/")
        self.api_key = api_key or ""
        self.api_secret = api_secret or ""
        self.timeout = max(5, int(timeout))
        self.page_size = max(1, int(page_size))
        self._session = None

    @classmethod
    def from_settings(cls) -> "ErpnextClient":
        cfg = settings.ERPNEXT
        return cls(cfg["URL"], cfg["API_KEY"], cfg["API_SECRET"], cfg["TIMEOUT"], cfg["PAGE_SIZE"])

    def is_configured(self) -> bool:
        return bool(self.url and self.api_key and self.api_secret)

    @property
    def session(self) -> requests.Session:
        if self._session is None:
            session = requests.Session()
            # Retry network failures and ERPNext 5xx errors, never 4xx
            # (a 401/403 means the API key or its permissions are wrong).
            retry = Retry(
                total=3,
                backoff_factor=2,
                status_forcelist=[500, 502, 503, 504],
                allowed_methods=["GET"],
                raise_on_status=False,
            )
            session.mount("https://", HTTPAdapter(max_retries=retry))
            session.mount("http://", HTTPAdapter(max_retries=retry))
            session.headers.update(
                {"Authorization": f"token {self.api_key}:{self.api_secret}", "Accept": "application/json"}
            )
            self._session = session
        return self._session

    def list(
        self, doctype: str, fields: list[str], filters: list | None = None, order_by: str = "modified asc"
    ) -> Iterator[dict]:
        """Every record of a DocType matching the filters, page by page."""
        if not self.is_configured():
            raise ErpnextError("ERPNext is not configured. Set ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET.")

        start = 0
        while True:
            try:
                response = self.session.get(
                    f"{self.url}/api/resource/{requests.utils.quote(doctype)}",
                    params={
                        "fields": json.dumps(fields),
                        "filters": json.dumps(filters or []),
                        "order_by": order_by,
                        "limit_start": start,
                        "limit_page_length": self.page_size,
                    },
                    timeout=self.timeout,
                )
            except requests.RequestException as exc:
                raise ErpnextError(f"Could not reach ERPNext at {self.url}: {exc}") from exc

            if response.status_code >= 400:
                raise ErpnextError(
                    f"ERPNext returned HTTP {response.status_code} for {doctype}: {response.text[:300]}"
                )

            try:
                rows = response.json().get("data")
            except ValueError as exc:
                raise ErpnextError(f"ERPNext sent a non-JSON answer for {doctype}.") from exc

            if not isinstance(rows, list):
                raise ErpnextError(f"Unexpected ERPNext answer for {doctype}: no data list.")

            yield from rows

            if len(rows) < self.page_size:
                return
            start += self.page_size
