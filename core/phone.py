"""
Indian mobile number handling, used by every module that stores a phone.
"""

import re

MOBILE_RE = re.compile(r"^[6-9]\d{9}$")


def normalize(value: str | None) -> str:
    """
    "+91 98765-43210", "098765 43210" or "919876543210" -> "9876543210".
    Anything that is not a valid mobile is returned trimmed and unchanged
    (max 20 characters), so no data is lost; is_valid_mobile() tells them apart.
    """
    if value is None:
        return ""
    value = str(value).strip()
    if not value:
        return ""

    digits = re.sub(r"\D+", "", value)
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]

    return digits if MOBILE_RE.match(digits) else value[:20]


def is_valid_mobile(value: str | None) -> bool:
    return bool(value) and MOBILE_RE.match(value) is not None
