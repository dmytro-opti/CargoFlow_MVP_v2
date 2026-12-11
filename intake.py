"""Reviewable English/Ukrainian free-text intake without external AI services."""

import re
from uuid import uuid4

from currencies import to_eur
from engine import parse

ALIASES = {
    "Kyiv": ["kyiv", "kiev", "київ", "києва", "киев"],
    "Lviv": ["lviv", "львів", "львова", "львов"],
    "Vinnytsia": ["vinnytsia", "vinnitsa", "вінниця", "вінниці", "вінницю"],
    "Odesa": ["odesa", "odessa", "одеса", "одеси", "одесу"],
    "Dnipro": ["dnipro", "дніпро", "дніпра"],
    "Kharkiv": ["kharkiv", "харків", "харкова"],
    "Poltava": ["poltava", "полтава", "полтави"],
    "Zhytomyr": ["zhytomyr", "житомир", "житомира"],
    "Rivne": ["rivne", "рівне", "рівного"],
    "Ternopil": ["ternopil", "тернопіль", "тернополя"],
    "Khmelnytskyi": ["khmelnytskyi", "хмельницький", "хмельницького"],
    "Chernivtsi": ["chernivtsi", "чернівці", "чернівців"],
    "Mykolaiv": ["mykolaiv", "миколаїв", "миколаєва"],
    "Uman": ["uman", "умань", "умані"],
    "Warsaw": ["warsaw", "warszawa", "варшава", "варшави"],
    "Berlin": ["berlin", "берлін", "берліна"],
    "Prague": ["prague", "praha", "прага", "праги"],
    "Chisinau": ["chisinau", "chișinău", "кишинів", "кишинева", "кишинеу"],
    "Krakow": ["krakow", "kraków", "краків", "кракова"],
    "Budapest": ["budapest", "будапешт"],
    "Bucharest": ["bucharest", "bucuresti", "бухарест"],
    "Stryzhavka": ["stryzhavka", "стрижавка", "стрижавки", "стрижавку"],
    "Yakushyntsi": ["yakushyntsi", "якушинці", "якушинців"],
    "Lityn": ["lityn", "літин", "літина", "літину"],
    "VinnytsiaStation": [
        "vinnytsiastation",
        "vinnytsia railway station",
        "вінницький вокзал",
        "вокзал вінниці",
        "вокзал вінниця",
    ],
}
NUMBER = r"\d+(?:[ ,.]\d+)*"


def number(value):
    value = value.strip().replace(" ", "")
    if "," in value and "." not in value:
        value = value.replace(",", "" if len(value.rsplit(",", 1)[-1]) == 3 else ".")
    return float(value)


def extract(text):
    if not isinstance(text, str) or not text.strip() or len(text) > 5000:
        raise ValueError("Enter an order message of 1–5,000 characters")
    if "|" in text:
        return {"order": parse(text), "missing": [], "warnings": [], "parser": "structured"}
    mentions = []
    for city, aliases in ALIASES.items():
        matches = [
            re.search(r"(?<!\w)" + re.escape(alias) + r"(?!\w)", text, re.I) for alias in aliases
        ]
        for m in matches:
            if m:
                mentions.append((m.start(), -len(m[0]), city))
    selected = []
    end = -1
    seen = set()
    for pos, neg_length, city in sorted(mentions):
        if pos >= end and city not in seen:
            selected.append((pos, city))
            seen.add(city)
            end = pos - neg_length
    mentions = selected
    order = dict(
        id="TXT-" + uuid4().hex[:8].upper(),
        a=mentions[0][1] if mentions else "",
        b=mentions[1][1] if len(mentions) > 1 else "",
        kg=0,
        m3=0,
        amount=0,
        currency="UAH",
        early=0,
        late=48,
        due=96,
        kind="cargo",
        skill=None,
        service_hours=0,
    )
    currency_pattern = r"EUR|PLN|MDL|UAH|USD|€|\$|zł|lei|леїв|лей|грн|гривень|євро|злотих"
    money = re.search(r"(" + NUMBER + r")\s*(" + currency_pattern + r")(?!\w)", text, re.I)
    reverse = re.search(r"(€|\$)\s*(" + NUMBER + r")", text)
    symbols = {
        "€": "EUR",
        "$": "USD",
        "zł": "PLN",
        "lei": "MDL",
        "леїв": "MDL",
        "лей": "MDL",
        "грн": "UAH",
        "гривень": "UAH",
        "євро": "EUR",
        "злотих": "PLN",
    }
    if money:
        order["amount"] = number(money[1])
        order["currency"] = symbols.get(money[2].lower(), money[2].upper())
    elif reverse:
        order["amount"] = number(reverse[2])
        order["currency"] = symbols[reverse[1]]
    weight = re.search(r"(" + NUMBER + r")\s*(kg|кг|tonnes?|tons?|т)(?!\w)", text, re.I)
    volume = re.search(r"(" + NUMBER + r")\s*(m3|m³|м3|м³|cbm)(?!\w)", text, re.I)
    if weight:
        order["kg"] = number(weight[1]) * (
            1000 if weight[2].lower() in ("t", "т", "ton", "tons", "tonne", "tonnes") else 1
        )
    if volume:
        order["m3"] = number(volume[1])
    warnings = []
    pickup = re.search(
        r"(?:pickup|pick up|забрати|завантаження)[^\d]{0,20}(\d+(?:[.,]\d+)?)\s*(?:h|hours?|год)",
        text,
        re.I,
    )
    delivery = re.search(
        r"(?:deliver(?:y)?|due|доставити|доставка)[^\d]{0,20}(\d+(?:[.,]\d+)?)\s*(?:h|hours?|год)",
        text,
        re.I,
    )
    if pickup:
        order["late"] = number(pickup[1])
    if delivery:
        order["due"] = number(delivery[1])
        if not pickup:
            order["late"] = min(order["late"], order["due"])
    if not pickup or not delivery:
        warnings.append(
            "Timing was partly omitted. Review the draft pickup and delivery limits before adding."
        )
    if re.search(r"electrician|electric service|електрик", text, re.I):
        order.update(kind="service", kg=0, m3=0, skill="electric", service_hours=2)
        warnings.append(
            "Service duration defaults to 2 hours. The service vehicle has an electrician."
        )
    elif passengers := re.search(r"(\d+)\s*(?:passengers?|people|пасажир\w*|люд\w*)", text, re.I):
        order.update(
            kind="passenger", goods="passengers", passengers=int(passengers[1]), kg=0, m3=0
        )
    elif re.search(r"glass|скло|скла|склян", text, re.I):
        order["goods"] = "glass"
    elif re.search(r"electronic|електрон|плат[аи]", text, re.I):
        order["goods"] = "electronics"
    order["revenue"] = to_eur(order["amount"], order["currency"])
    missing = [k for k in ("a", "b", "amount") if not order[k]]
    if order["kind"] == "cargo":
        missing.extend(k for k in ("kg", "m3") if not order[k])
    if order.get("kind", "cargo") == "cargo":
        if re.search(r"гідро.?борт|гидро.?борт|hydroboard|tail[ -]?lift|liftgate", text, re.I):
            item = re.search(
                r"(?:гідро.?борт\w*|гидро.?борт\w*|hydroboard|tail[ -]?lift|liftgate)\s*[:=]?\s*(\d+(?:[.,]\d+)?)\s*(?:кг|kg)",
                text,
                re.I,
            )
            order["lift_load_kg"] = float(item[1].replace(",", ".")) if item else order.get("kg", 0)
        order["needs_pallet_jack"] = bool(
            re.search(r"рокл|палетн\w* віз|pallet (?:jack|truck)", text, re.I)
        )
    return {
        "order": order,
        "missing": missing,
        "warnings": warnings,
        "parser": "local rules (English / Ukrainian)",
    }
