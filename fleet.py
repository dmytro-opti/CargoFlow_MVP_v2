"""Vehicle fittings, driver fixtures and capacity checks for each assignment."""

from copy import deepcopy

GOODS = ("general", "glass", "electronics", "passengers")
SHUTTLE = dict(
    id="SHUTTLE",
    name="Ford Transit Kombi",
    plate="AB 8402 CF",
    base="VinnytsiaStation",
    kg=450,
    m3=3.0,
    tank=75,
    fuel=60,
    empty=8.5,
    loaded=12,
    wear=0.13,
)
FLEET = {
    "VAN": {
        "driver": "oleksandr",
        "goods": ["general", "glass", "electronics", "passengers"],
        "max_seats": 6,
        "seats": 6,
    },
    "TRUCK": {
        "driver": "andrii",
        "goods": ["general", "glass", "electronics"],
        "max_seats": 0,
        "seats": 0,
    },
    "SEMI": {
        "driver": "maksym",
        "goods": ["general", "electronics"],
        "max_seats": 0,
        "seats": 0,
    },
    "CAR": {
        "driver": "iryna",
        "goods": ["general", "electronics", "passengers"],
        "max_seats": 3,
        "seats": 3,
    },
    "SHUTTLE": {
        "automatic": False,
        "driver": "nataliia",
        "goods": ["general", "electronics", "passengers"],
        "max_seats": 8,
        "seats": 8,
    },
}
DRIVERS = {
    "oleksandr": {"uk": "Олександр Коваль", "en": "Oleksandr Koval"},
    "andrii": {"uk": "Андрій Мельник", "en": "Andrii Melnyk"},
    "maksym": {"uk": "Максим Савчук", "en": "Maksym Savchuk"},
    "iryna": {"uk": "Ірина Волошина", "en": "Iryna Voloshyna"},
    "nataliia": {"uk": "Наталія Бондар", "en": "Nataliia Bondar"},
}


# Installed demonstration equipment. Ratings are per lifted item.
FITTINGS = {
    "TRUCK": (1000, True),
    "DAILY": (600, True),
    "ATEGO": (1500, True),
    "DAF": (1000, True),
    "BOXER": (500, False),
    "ISUZU": (800, True),
}


def minimum_cargo_fill(payload):
    """Dispatch policy for a dedicated cargo leg, measured by weight or body space."""
    if payload >= 12000:
        return 0.60
    if payload >= 3500:
        return 0.10
    return 0.08 if payload >= 1000 else 0


def underfilled(vehicle, order):
    return (
        order.get("kind", "cargo") == "cargo"
        and vehicle["kg"] > 0
        and vehicle["m3"] > 0
        and load_fraction(vehicle, order) < minimum_cargo_fill(vehicle["kg"])
    )


def can_carry(vehicle, order):
    if order.get("offered_vehicle") and order["offered_vehicle"] != vehicle["id"]:
        return False
    if order.get("lift_load_kg", 0) > vehicle.get("tail_lift_kg", 0) or (
        order.get("needs_pallet_jack") and not vehicle.get("pallet_jack")
    ):
        return False
    if order.get("kind") == "service":
        return order.get("skill") in vehicle.get("skills", [])
    if order.get("kind") == "passenger":
        return (
            "passengers" in vehicle["goods"] and 0 < order.get("passengers", 0) <= vehicle["seats"]
        )
    return (
        order.get("goods", "general") in vehicle["goods"]
        and order["kg"] <= vehicle["kg"]
        and order["m3"] <= vehicle["m3"]
    )


def fits(vehicle, order):
    return can_carry(vehicle, order) and not underfilled(vehicle, order)


def load_fraction(vehicle, order):
    if not order or order.get("kind") == "service":
        return 0
    if order.get("kind") == "passenger":
        return order["passengers"] / vehicle["seats"]
    return max(order["kg"] / vehicle["kg"], order["m3"] / vehicle["m3"])


def apply_report(route, report):
    """Insert a paid stationary period into an existing timeline without moving its past."""
    route = deepcopy(route)
    at, hours = report["at"], report["minutes"] / 60
    for e in route["events"]:
        if e["end"] <= at:
            continue
        start = e.get("start", e["end"])
        if "movements" in e:
            timeline = []
            for m in e["movements"]:
                if m["end"] <= at:
                    timeline.append(m)
                    continue
                if m["start"] < at:
                    p = m["p0"] + (m["p1"] - m["p0"]) * (at - m["start"]) / (m["end"] - m["start"])
                    timeline.append(dict(m, end=at, p1=p))
                    m = dict(m, start=at, p0=p)
                timeline.append(dict(m, start=m["start"] + hours, end=m["end"] + hours))
            e["movements"] = timeline
            if start <= at < e["end"]:
                e["cost"] = round(e["cost"] + 12 * hours, 2)
        if "start" in e and start >= at:
            e["start"] += hours
        e["end"] += hours
    route["events"].append(
        dict(type="incident", kind=report["kind"], start=at, end=at + hours, reported=True)
    )
    route["events"].sort(key=lambda e: e["end"])
    route["hours"] += hours
    route["traffic_hours"] = route.get("traffic_hours", 0) + hours
    route["costs"]["driver"] = round(route["costs"]["driver"] + 12 * hours, 2)
    route["profit"] = round(route["profit"] - 12 * hours, 2)
    route["profit_per_hour"] = round(route["profit"] / route["hours"], 2)
    minutes = round(route["hours"] * 60)
    route["duration"] = f"{minutes // 60} h {minutes % 60:02d} min"
    return route


# Demonstration configurations. Seats count passengers and exclude the driver.
# id, model, base, kg, m³, seats, tank, empty/loaded litres per 100 km, wear,
# toll class, equipment, driver key, name (UK / EN), registration.
EXTRA_SPECS = [
    (
        "CRAFTER",
        "Volkswagen Crafter",
        "Rivne",
        1450,
        13,
        2,
        75,
        10,
        14,
        0.14,
        0.75,
        ["general", "glass", "passengers"],
        "taras",
        "Тарас Гнатюк",
        "Taras Hnatiuk",
        "BK 4105 CF",
    ),
    (
        "DAILY",
        "Iveco Daily",
        "Vinnytsia",
        2300,
        16,
        2,
        95,
        11,
        16,
        0.16,
        0.8,
        ["general", "electronics", "passengers"],
        "olena",
        "Олена Мазур",
        "Olena Mazur",
        "AB 1620 CF",
    ),
    (
        "ATEGO",
        "Mercedes-Benz Atego",
        "Khmelnytskyi",
        6000,
        32,
        0,
        180,
        17,
        23,
        0.21,
        1,
        ["general", "glass"],
        "roman",
        "Роман Лисенко",
        "Roman Lysenko",
        "BX 6380 CF",
    ),
    (
        "DAF",
        "DAF LF",
        "Poltava",
        7200,
        38,
        0,
        210,
        18,
        24,
        0.23,
        1,
        ["general", "electronics"],
        "anna",
        "Анна Романюк",
        "Anna Romaniuk",
        "BI 4750 CF",
    ),
    (
        "SCANIA",
        "Scania R450",
        "Dnipro",
        20000,
        88,
        0,
        580,
        26,
        34,
        0.34,
        1.5,
        ["general", "glass"],
        "bohdan",
        "Богдан Бойко",
        "Bohdan Boiko",
        "AE 8504 CF",
    ),
    (
        "RENAULT",
        "Renault Master",
        "Ternopil",
        1450,
        12,
        2,
        85,
        9,
        13,
        0.13,
        0.75,
        ["general", "electronics", "passengers"],
        "oksana",
        "Оксана Левко",
        "Oksana Levko",
        "BO 3421 CF",
    ),
    (
        "BOXER",
        "Peugeot Boxer",
        "Odesa",
        1600,
        14,
        0,
        90,
        10,
        14,
        0.14,
        0.75,
        ["general", "glass"],
        "mykola",
        "Микола Шевчук",
        "Mykola Shevchuk",
        "BH 8134 CF",
    ),
    (
        "TOURNEO",
        "Ford Tourneo Custom",
        "Stryzhavka",
        350,
        2,
        8,
        75,
        8,
        12,
        0.12,
        0.6,
        ["general", "electronics", "passengers"],
        "sofiia",
        "Софія Гринь",
        "Sofiia Hryn",
        "AB 8031 CF",
    ),
    (
        "COASTER",
        "Toyota Coaster",
        "VinnytsiaStation",
        300,
        2,
        18,
        95,
        13,
        19,
        0.19,
        0.85,
        ["general", "passengers"],
        "serhii",
        "Сергій Поліщук",
        "Serhii Polishchuk",
        "AB 1807 CF",
    ),
    (
        "CITAN",
        "Mercedes-Benz Citan",
        "Chernivtsi",
        650,
        3,
        4,
        60,
        7,
        10,
        0.10,
        0.55,
        ["general", "electronics", "passengers"],
        "marta",
        "Марта Клим",
        "Marta Klym",
        "CE 4511 CF",
    ),
    (
        "ISUZU",
        "Isuzu NQR",
        "Zhytomyr",
        4800,
        26,
        0,
        140,
        15,
        20,
        0.18,
        1,
        ["general", "glass", "electronics"],
        "petro",
        "Петро Ткач",
        "Petro Tkach",
        "AM 8702 CF",
    ),
]
EXTRA_MODELS = [SHUTTLE]
EXTRA_TOLLS = {"SHUTTLE": 0.75}
for (
    vid,
    name,
    base,
    kg,
    volume,
    seats,
    tank,
    empty,
    loaded,
    wear,
    toll,
    goods,
    driver,
    uk,
    en,
    plate,
) in EXTRA_SPECS:
    EXTRA_MODELS.append(
        dict(
            id=vid,
            name=name,
            base=base,
            kg=kg,
            m3=volume,
            tank=tank,
            fuel=tank * 0.8,
            empty=empty,
            loaded=loaded,
            wear=wear,
            plate=plate,
        )
    )
    FLEET[vid] = dict(driver=driver, goods=goods, max_seats=seats, seats=seats)
    DRIVERS[driver] = dict(uk=uk, en=en)
    EXTRA_TOLLS[vid] = toll
