"""Daily weather forecast for each restaurant's town, from Open-Meteo (https://open-meteo.com, CC BY 4.0).

The forecast models only know Sunny, Cloudy and Rainy, so every forecast day is turned into one of these with
two fixed rules. The rules are our own choice and were not learned from data.
"""

from __future__ import annotations

import time
from datetime import date

import requests

URL = "https://api.open-meteo.com/v1/forecast"
SOURCE = "Open-Meteo"
FORECAST_DAYS = 16
TIMEOUT_SECONDS = 5
FRESH_SECONDS = 60 * 60  # ask again after one hour
KEEP_SECONDS = 6 * 60 * 60  # when the service fails, an answer up to six hours old is still used

RAINY_FROM_MM = 2.5  # a day with at least this much rain is Rainy (the India Meteorological Department's "rainy day")
CLOUDY_FROM_PERCENT = 62.5  # a dry day with at least this much cloud (5 of 8 parts of the sky) is Cloudy, else Sunny

# Town centre of each restaurant's district: latitude, longitude.
COORDINATES = {
    "Anuradhapura Rest House": (8.3114, 80.4037),
    "Badulla Green Cafe": (6.9934, 81.0550),
    "Batticaloa Family Restaurant": (7.7102, 81.6924),
    "Colombo City Restaurant": (6.9271, 79.8612),
    "Galle Coast Kitchen": (6.0535, 80.2210),
    "Hambantota Coastal Hotel": (6.1241, 81.1185),
    "Jaffna Spice House": (9.6615, 80.0255),
    "Kalpana's Hotel": (7.2513, 80.3464),
    "Kandy Hill Foods": (7.2906, 80.6337),
    "Kurunegala Family Hotel": (7.4863, 80.3647),
    "Matara Southern Kitchen": (5.9549, 80.5550),
    "Negombo Lagoon Restaurant": (7.2083, 79.8358),
    "Nuwara Eliya Hill Cafe": (6.9497, 80.7891),
    "Ratnapura Food Corner": (6.6828, 80.3992),
    "Trincomalee Harbour Foods": (8.5874, 81.2152),
}

_cache: dict[str, tuple[float, list[dict]]] = {}


class WeatherUnavailable(Exception):
    """The weather service gave no usable answer."""


def reset_cache() -> None:
    _cache.clear()


def category(rain_mm: float, cloud_percent: float) -> str:
    if rain_mm >= RAINY_FROM_MM:
        return "Rainy"
    return "Cloudy" if cloud_percent >= CLOUDY_FROM_PERCENT else "Sunny"


def _fetch(restaurant: str) -> list[dict]:
    latitude, longitude = COORDINATES[restaurant]
    params = {
        "latitude": latitude,
        "longitude": longitude,
        "daily": "precipitation_sum,cloud_cover_mean",
        "timezone": "Asia/Colombo",
        "forecast_days": FORECAST_DAYS,
    }
    try:
        response = requests.get(URL, params=params, timeout=TIMEOUT_SECONDS)
        response.raise_for_status()
        daily = response.json()["daily"]
        rows = list(zip(daily["time"], daily["precipitation_sum"], daily["cloud_cover_mean"], strict=True))
        # The last days can have empty values; those days have no forecast.
        days = [
            {"date": date.fromisoformat(day), "weather": category(rain, cloud), "rain_mm": round(rain, 1)}
            for day, rain, cloud in rows
            if None not in (rain, cloud)
        ]
    except (requests.RequestException, KeyError, TypeError, ValueError) as error:
        raise WeatherUnavailable("The weather forecast is not available right now.") from error
    if not days:
        raise WeatherUnavailable("The weather forecast is not available right now.")
    return days


def forecast(restaurant: str) -> list[dict]:
    """The coming days for one restaurant. Raises WeatherUnavailable when there is no answer that is recent enough."""
    now = time.monotonic()
    saved = _cache.get(restaurant)
    if saved and now - saved[0] < FRESH_SECONDS:
        return saved[1]
    try:
        days = _fetch(restaurant)
    except WeatherUnavailable:
        if saved and now - saved[0] < KEEP_SECONDS:
            return saved[1]
        raise
    _cache[restaurant] = (now, days)
    return days
