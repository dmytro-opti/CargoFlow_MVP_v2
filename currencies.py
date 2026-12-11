"""Currency normalization. All optimizer amounts are stored in EUR."""

import json
import ssl
import math
import threading
from pathlib import Path
from urllib.request import urlopen

SUPPORTED = {"EUR": "Euro", "PLN": "Polish złoty", "MDL": "Moldovan leu", "UAH": "Ukrainian hryvnia", "USD": "US dollar"}
NBU_URL = "https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json"
_lock = threading.RLock()
_rows = json.loads((Path(__file__).parent / "static/assets/rates.json").read_text())
_live = False


def snapshot():
    with _lock:
        eur = _rows["EUR"]["rate"]
        rates = {"EUR": 1.0, "UAH": eur}
        rates.update({code: eur / row["rate"] for code, row in _rows.items()})
        return {"base": "EUR", "rates": rates, "names": SUPPORTED,
                "date": _rows["EUR"]["exchangedate"], "live": _live,
                "source": "National Bank of Ukraine", "url": "https://bank.gov.ua/ua/markets/exchangerates",
                "note": "Reference rates; payment providers may apply different rates."}


def to_eur(amount, currency="EUR", rates=None):
    if not isinstance(currency, str):
        raise ValueError("Currency must be an ISO code such as UAH, EUR, PLN or MDL")
    currency = currency.upper()
    rates = rates or snapshot()["rates"]
    if currency not in rates:
        raise ValueError(f"Unsupported currency: {currency}")
    value = float(amount)
    if not math.isfinite(value):
        raise ValueError("Amounts must be finite numbers")
    return value / rates[currency]


def refresh():
    """Keep the last usable snapshot if the rate provider is unreachable."""
    global _rows, _live
    context = ssl.create_default_context(cafile="/etc/ssl/cert.pem" if Path("/etc/ssl/cert.pem").exists() else None)
    with urlopen(NBU_URL, timeout=7, context=context) as response:
        data = json.load(response)
    rows = {r["cc"]: r for r in data if r.get("cc") in ("EUR", "PLN", "MDL", "USD")}
    if len(rows) != 4 or any(not isinstance(r.get("rate"), (int, float)) or r["rate"] <= 0 for r in rows.values()):
        raise ValueError("The exchange-rate provider returned incomplete rates")
    with _lock:
        _rows, _live = rows, True
    return snapshot()
