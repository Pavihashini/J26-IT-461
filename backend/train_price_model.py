"""Simulates surplus auctions, trains the starting price model on them and tests it.

There is no real bidding history yet, so EVERY auction here is made by simulate() below with the
assumptions written in ASSUMPTIONS. None of them was measured. The scores show that the method
works on this simulation. They are not real-world accuracy.

Usage (from the backend folder, with the virtual environment active):
    python train_price_model.py

It takes about a minute, needs no database and always gives the same result.
"""

from __future__ import annotations

import json

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor, RandomForestClassifier, RandomForestRegressor
from sklearn.impute import SimpleImputer
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, average_precision_score, brier_score_loss, f1_score, mean_absolute_error, precision_score, recall_score, roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeClassifier

from app.ml import price_model as pm

SEED = 42
MARKETS = 800  # simulated restaurants, each with its own number of customers
LISTINGS_EACH = 120
PARTS = {"train": 600, "validation": 100, "test": 100}  # whole restaurants, so a test restaurant is never seen in training
TARGET = "sale_success"
MAXIMUM_SHARE = 0.70
REPLAYS = 20  # each auction is replayed this many times with new customers to compare starting prices

ASSUMPTIONS = {
    "interested_customers": 5.0,  # typical number for one Rs. 1,000 meal, 15 minutes, 7-9 PM
    "market_spread": 0.6,  # how much restaurants differ (sigma of a lognormal)
    "listing_spread": 0.25,  # luck of one evening: weather, photo and so on
    "duration_power": 0.5,  # four times longer gives two times more customers
    "pack_price_power": -0.3,  # expensive packs interest fewer people
    "weekend_factor": 1.15,
    # Nobody knows the next three for surplus food in Sri Lanka, so every simulated restaurant draws its own.
    "share_who_stay": [0.2, 1.0],  # customers who come back and bid again after somebody bids more; the rest bid once and leave
    "high_start_deterrent": [0.0, 1.6],  # a high first price also puts off some people who could pay it
    "mean_value_share": [0.33, 0.63],  # what a customer would pay for one surplus portion, as a share of the normal price
    "value_spread": 0.17,
    "pack_value_power": -0.1,  # per portion, people pay less for bigger packs
    "bid_step_share": 0.02,
    "category_interest": {"Kottu": 1.10, "Fried rice": 1.10, "Biryani": 1.15, "Burger": 0.95, "Submarine": 0.85, "Hot dog": 0.75, "Other": 0.80},
    "hour_interest": {"8-11": 0.4, "11-14": 1.0, "14-18": 0.6, "18-21": 1.0, "21-22": 0.85, "22-24": 0.5},
}


# ----------------------------------------------------------------- simulation
def make_listings(rng: np.random.Generator) -> pd.DataFrame:
    """Listings with random settings, for restaurants that differ in ways the model cannot see."""
    count = MARKETS * LISTINGS_EACH
    market = np.repeat(np.arange(MARKETS), LISTINGS_EACH)
    category = rng.choice(pm.CATEGORIES, count, p=[0.22, 0.22, 0.16, 0.13, 0.10, 0.07, 0.10])
    evening = rng.random(count) < 0.6
    frame = pd.DataFrame(
        {
            "market": market,
            "category": category,
            "portions": np.minimum(1 + rng.geometric(0.35, count) - 1, 20),
            "price_per_portion": np.clip(rng.lognormal(np.log(900), 0.35, count), 200, 3000).round(-1),
            "minutes_open": np.where(rng.random(count) < 0.7, rng.choice([15.0, 30.0, 60.0], count), np.exp(rng.uniform(np.log(5), np.log(360), count)).round()),
            "minutes_to_collect": np.where(rng.random(count) < 0.8, rng.choice([30.0, 60.0, 120.0], count), rng.integers(30, 361, count)),
            "opening_hour": np.where(evening, rng.uniform(20, 22, count), rng.uniform(8, 24, count)).round(2),
            "is_weekend": (rng.random(count) < 2 / 7).astype(int),
        }
    )
    # The starting price is random, so its effect is not mixed up with other causes. Half of the time it stays
    # near the restaurant's own habit, so that a history of only low (or only high) starting prices also occurs.
    habit = rng.uniform(0.20, 0.60, MARKETS)[market]
    near_habit = np.clip(habit + rng.normal(0, 0.02, count), 0.20, 0.68)
    follows = (rng.random(MARKETS) < 0.7)[market] & (rng.random(count) < 0.7)
    frame["start_share"] = np.where(follows, near_habit, rng.uniform(0.20, 0.68, count)).round(3)
    # Bigger packs exist, but are rarer.
    large = rng.random(count) < 0.12
    frame.loc[large, "portions"] = rng.integers(5, 21, int(large.sum()))
    for name in pm.CATEGORIES:
        frame[f"category_{name.lower().replace(' ', '_')}"] = (frame["category"] == name).astype(int)
    frame["market_size"] = np.exp(rng.normal(0, ASSUMPTIONS["market_spread"], MARKETS))[market]
    for name in ("share_who_stay", "high_start_deterrent", "mean_value_share"):
        frame[name] = rng.uniform(*ASSUMPTIONS[name], MARKETS)[market]
    return frame


def expected_customers(frame: pd.DataFrame, rules: dict) -> np.ndarray:
    hour = np.select(
        [frame["opening_hour"] < limit for limit in (11, 14, 18, 21, 22)],
        [rules["hour_interest"][key] for key in ("8-11", "11-14", "14-18", "18-21", "21-22")],
        rules["hour_interest"]["22-24"],
    )
    return (
        rules["interested_customers"]
        * frame["market_size"].to_numpy()
        * frame["category"].map(rules["category_interest"]).to_numpy()
        * hour
        * (frame["minutes_open"].to_numpy() / 15) ** rules["duration_power"]
        * (frame["portions"] * frame["price_per_portion"] / 1000).to_numpy() ** rules["pack_price_power"]
        * np.where(frame["is_weekend"] == 1, rules["weekend_factor"], 1.0)
        * np.interp(frame["minutes_to_collect"], [30, 60, 120], [0.8, 1.0, 1.1])
    )


def simulate(frame: pd.DataFrame, shares: list[np.ndarray], rng: np.random.Generator, rules: dict = ASSUMPTIONS) -> list[pd.DataFrame]:
    """Runs each auction once per entry of shares (starting prices), with exactly the same customers every time.

    Customers arrive one after the other. Each has a private highest price and bids the smallest
    amount that puts them in front, as in the app. When two customers who both stay want the meal,
    they raise each other until one stops. A bid of 70% wins at once.
    """
    rows = len(frame)
    arrivals = rng.poisson(expected_customers(frame, rules) * np.exp(rng.normal(0, rules["listing_spread"], rows)))
    order = np.argsort(-arrivals, kind="stable")  # busiest first, so later arrivals only touch the first rows
    arrivals = arrivals[order]
    most = int(arrivals[0])
    value = frame["mean_value_share"].to_numpy() + rules.get("value_shift", 0)
    mean = (value * frame["portions"].to_numpy() ** rules["pack_value_power"] + rng.normal(0, 0.05, rows))[order]
    limits = np.clip(rng.normal(mean[:, None], rules["value_spread"], (rows, most)), 0, 1)
    mood = rng.random((rows, most))
    stay_share = np.full(rows, rules["everyone_stays"]) if "everyone_stays" in rules else frame["share_who_stay"].to_numpy()[order]
    stays = rng.random((rows, most)) < stay_share[:, None]
    deterrent = frame["high_start_deterrent"].to_numpy()[order] * rules.get("deterrent_factor", 1)
    counts = [int((arrivals > index).sum()) for index in range(most)]
    step = rules["bid_step_share"]
    outcomes = []
    for given in shares:
        start = given[order]
        put_off = mood > np.exp(-deterrent * (start - 0.20))[:, None]
        price = np.zeros(rows)
        leader = np.zeros(rows)  # the leading customer's own limit
        leader_stays = np.zeros(rows, bool)
        bidders = np.zeros(rows, int)
        for index, count in enumerate(counts):
            now, lead, lead_stays, seen = price[:count], leader[:count], leader_stays[:count], bidders[:count]
            limit, new_stays = limits[:count, index], stays[:count, index]
            first = seen == 0
            joins = ~put_off[:count, index] & (now < MAXIMUM_SHARE - 1e-9) & (limit >= np.where(first, start[:count], now + step))
            # What the two do after the new bid, if the old leader comes back.
            fight = np.maximum(now + step, np.minimum(np.minimum(limit, lead) + step, np.maximum(limit, lead)))
            answer = lead >= now + 2 * step
            again = lead_stays & ~first
            keeps_lead = again & np.where(new_stays, lead > limit, answer)
            after = np.where(again & new_stays, fight, np.where(again & answer, now + 2 * step, now + step))
            after = np.minimum(MAXIMUM_SHARE, np.where(first, start[:count], after))
            price[:count] = np.where(joins, after, now)
            leader[:count] = np.where(joins & ~keeps_lead, limit, lead)
            leader_stays[:count] = np.where(joins & ~keeps_lead, new_stays, lead_stays)
            bidders[:count] = seen + joins
        outcome = pd.DataFrame({TARGET: (bidders > 0).astype(int), "winning_share": np.where(bidders > 0, price, 0.0).round(4), "bidders": bidders}, index=frame.index[order])
        outcomes.append(outcome.sort_index())
    return outcomes


def add_history(frame: pd.DataFrame) -> pd.DataFrame:
    """The recent_ inputs use only earlier auctions of the same restaurant."""
    past = frame.groupby("market")
    recent = lambda rows, least: rows.shift(1).rolling(pm.HISTORY_LISTINGS, min_periods=least).mean()  # noqa: E731
    enough = past.cumcount() >= pm.MIN_HISTORY
    frame["recent_bidders"] = past["bidders"].transform(recent, pm.MIN_HISTORY)
    frame["recent_start_share"] = past["start_share"].transform(recent, pm.MIN_HISTORY)
    sold_only = frame["winning_share"].where(frame[TARGET] == 1)
    frame["recent_winning_share"] = sold_only.groupby(frame["market"]).transform(recent, 1).where(enough)
    # A new restaurant has no history at all. Hide it for some auctions, so the model learns that case well.
    frame.loc[past.cumcount() % 5 == 0, list(pm.HISTORY_COLUMNS)] = np.nan
    return frame


# ----------------------------------------------------------------- tests
def sale_scores(actual: np.ndarray, chance: np.ndarray) -> dict:
    guess = chance >= 0.5
    return {
        "accuracy": round(float(accuracy_score(actual, guess)), 4),
        "precision": round(float(precision_score(actual, guess)), 4),
        "recall": round(float(recall_score(actual, guess)), 4),
        "f1": round(float(f1_score(actual, guess)), 4),
        "unsold_found": round(float(recall_score(1 - actual, ~guess)), 4),
        "roc_auc": round(float(roc_auc_score(actual, chance)), 4),
        "average_precision": round(float(average_precision_score(actual, chance)), 4),
        "average_precision_unsold": round(float(average_precision_score(1 - actual, 1 - chance)), 4),
        "brier": round(float(brier_score_loss(actual, chance)), 4),
    }


def calibration(actual: np.ndarray, chance: np.ndarray) -> list[dict]:
    group = np.minimum((chance * 5).astype(int), 4)
    return [
        {"group": f"{index * 20}-{(index + 1) * 20}%", "rows": int((group == index).sum()), "average_predicted": round(float(chance[group == index].mean()), 4), "share_sold": round(float(actual[group == index].mean()), 4)}
        for index in range(5)
        if (group == index).any()
    ]


def replay(frame: pd.DataFrame, rng: np.random.Generator, rules: dict = ASSUMPTIONS, repeats: int = REPLAYS) -> tuple[np.ndarray, np.ndarray]:
    """Share sold and money earned (as a share of the normal price) per auction, for every candidate starting price."""
    shares = [np.full(len(frame), share) for share in pm.CANDIDATE_SHARES]
    sold = np.zeros((len(frame), len(shares)))
    money = np.zeros_like(sold)
    for _ in range(repeats):
        for index, outcome in enumerate(simulate(frame, shares, rng, rules)):
            sold[:, index] += outcome[TARGET].to_numpy() / repeats
            money[:, index] += outcome["winning_share"].to_numpy() / repeats
    return sold, money


def compare_policies(frame: pd.DataFrame, policies: dict[str, np.ndarray], sold: np.ndarray, money: np.ndarray, rng: np.random.Generator) -> dict:
    """What each way of choosing the starting price would have earned, with the same customers for all of them."""
    rows = np.arange(len(frame))
    normal = (frame["portions"] * frame["price_per_portion"]).to_numpy()
    portions = frame["portions"].to_numpy()
    result = {}
    for name, column in policies.items():
        result[name] = {
            "average_start_share": round(float(np.asarray(pm.CANDIDATE_SHARES)[column].mean()), 4),
            "different_from_20": round(float((column > 0).mean()), 4),
            "sold": round(float(sold[rows, column].mean()), 4),
            "recovered_share_of_normal_price": round(float(money[rows, column].mean()), 4),
            "rupees_per_listing": round(float((money[rows, column] * normal).mean()), 1),
            "portions_not_sold": round(float(((1 - sold[rows, column]) * portions).sum() / portions.sum()), 4),
        }
        if name != "fixed_20":
            # 95% range over restaurants, not over single auctions: auctions of one restaurant are alike.
            for key, table in (("sold_change", sold), ("recovered_change", money)):
                change = pd.Series(table[rows, column] - table[:, 0]).groupby(frame["market"].to_numpy()).mean().to_numpy()
                draws = rng.choice(change, (2000, len(change))).mean(axis=1)
                result[name][key] = {"average": round(float(change.mean()), 4), "range_95": [round(float(value), 4) for value in np.percentile(draws, [2.5, 97.5])]}
    return result


def main() -> None:
    rng = np.random.default_rng(SEED)
    frame = make_listings(rng)
    frame = add_history(frame.join(simulate(frame, [frame["start_share"].to_numpy()], rng)[0]))
    order = rng.permutation(MARKETS)
    part_of = {market: part for part, group in zip(PARTS, np.split(order, np.cumsum(list(PARTS.values()))[:-1])) for market in group}
    frame["data_split"] = frame["market"].map(part_of)

    pm.MODEL_DIR.mkdir(parents=True, exist_ok=True)
    frame[["market", "data_split", *pm.FEATURE_COLUMNS, TARGET, "winning_share", "bidders"]].to_csv(pm.DATA_PATH, index=False, compression={"method": "gzip", "mtime": 0})

    train, validation, test = (frame[frame["data_split"] == part] for part in PARTS)
    features = pm.FEATURE_COLUMNS
    actual = test[TARGET].to_numpy()

    sold_train = train[train[TARGET] == 1]
    settings = {"max_iter": 300, "learning_rate": 0.05, "max_leaf_nodes": 15, "min_samples_leaf": 60, "l2_regularization": 5, "random_state": SEED}
    # A higher starting price can never raise the chance of a sale, and never lowers the winning bid of a sold meal.
    models = {
        "sale": HistGradientBoostingClassifier(monotonic_cst={"start_share": -1}, **settings).fit(train[features], train[TARGET]),
        "winning_share": HistGradientBoostingRegressor(monotonic_cst={"start_share": 1}, **settings).fit(sold_train[features], sold_train["winning_share"]),
    }
    # For comparison only. The app does not use the models below.
    forest = {
        "sale": RandomForestClassifier(n_estimators=100, max_depth=14, min_samples_leaf=25, max_features=0.7, max_samples=0.4, random_state=SEED, n_jobs=-1).fit(train[features], train[TARGET]),
        "winning_share": RandomForestRegressor(n_estimators=60, max_depth=12, min_samples_leaf=25, max_features=0.7, max_samples=0.4, random_state=SEED, n_jobs=-1).fit(sold_train[features], sold_train["winning_share"]),
    }
    logistic = make_pipeline(SimpleImputer(strategy="median", add_indicator=True), StandardScaler(), LogisticRegression(max_iter=1000))
    logistic.fit(train[features], train[TARGET])
    tree = DecisionTreeClassifier(max_depth=6, min_samples_leaf=50, random_state=SEED).fit(train[features], train[TARGET])
    classifiers = {"logistic_regression": logistic, "decision_tree": tree, "random_forest": forest["sale"], "gradient_boosting": models["sale"]}
    chances = {name: model.predict_proba(test[features])[:, 1] for name, model in classifiers.items()}
    sold_test = test[test[TARGET] == 1]

    # The strongest simple rule: one share for everybody, under the same limit. Chosen on the validation part only.
    sold, money = replay(validation, rng)
    allowed = sold.mean(axis=0) >= sold[:, 0].mean() - pm.MAX_CHANCE_DROP
    best_fixed = int(np.where(allowed, money.mean(axis=0), -1).argmax())

    chance, final = pm.score_prices(models, test)
    policies = {
        "fixed_20": np.zeros(len(test), int),
        "best_fixed": np.full(len(test), best_fixed),
        "ai": pm.choose(chance, final),
        "ai_limit_1_point": pm.choose(chance, final, max_drop=0.01),
        "ai_limit_5_points": pm.choose(chance, final, max_drop=0.05),
        "ai_money_only": pm.choose(chance, final, max_drop=1.0),
        "random_forest": pm.choose(*pm.score_prices(forest, test)),
    }
    scenarios = {
        "as_assumed": {},
        "half_the_customers": {"interested_customers": ASSUMPTIONS["interested_customers"] / 2},
        "twice_the_customers": {"interested_customers": ASSUMPTIONS["interested_customers"] * 2},
        "customers_pay_10_points_less": {"value_shift": -0.10},
        "everyone_stays_and_bids_again": {"everyone_stays": 1.0},
        "high_start_puts_off_twice_as_many": {"deterrent_factor": 2.0},
    }
    results = {}
    for name, change in scenarios.items():
        rules = {**ASSUMPTIONS, **change}
        sold, money = replay(test, np.random.default_rng(SEED + 2), rules)
        results[name] = compare_policies(test, policies, sold, money, rng)

    joblib.dump(models, pm.MODEL_PATH, compress=3)
    # How much worse the sale model gets (ROC-AUC) when one input is shuffled.
    sample = test.sample(4000, random_state=SEED)
    shuffled = permutation_importance(models["sale"], sample[features], sample[TARGET], scoring="roc_auc", n_repeats=3, random_state=SEED)
    importance = sorted(zip(features, shuffled.importances_mean), key=lambda pair: pair[1], reverse=True)
    metrics = {
        "model": pm.MODEL_NAME,
        "target": TARGET,
        "features": features,
        "data_note": pm.DATA_NOTE,
        "warning": "Every auction was made by a computer simulation with the assumptions below. None was recorded in a restaurant. The scores show that the method works on the simulation, not that it works with real customers.",
        "assumptions": ASSUMPTIONS,
        "parts": {part: {"restaurants": int(rows["market"].nunique()), "auctions": int(len(rows)), "share_sold": round(float(rows[TARGET].mean()), 4)} for part, rows in zip(PARTS, (train, validation, test))},
        "sale_model": {name: sale_scores(actual, chance) for name, chance in chances.items()},
        "calibration": calibration(actual, chances["gradient_boosting"]),
        "winning_share_mae": {
            **{name: round(float(mean_absolute_error(sold_test["winning_share"], pair["winning_share"].predict(sold_test[features]))), 4) for name, pair in (("gradient_boosting", models), ("random_forest", forest))},
            "always_average": round(float(mean_absolute_error(sold_test["winning_share"], np.full(len(sold_test), sold_train["winning_share"].mean()))), 4),
        },
        "importance_by_shuffling": {name: round(float(value), 4) for name, value in importance},
        "decision_rule": {"candidate_shares": list(pm.CANDIDATE_SHARES), "max_chance_drop": pm.MAX_CHANCE_DROP, "best_fixed_share_from_validation": pm.CANDIDATE_SHARES[best_fixed]},
        "policy_test": results,
    }
    pm.METRICS_PATH.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key: metrics[key] for key in ("parts", "sale_model", "calibration", "winning_share_mae", "importance_by_shuffling", "decision_rule", "policy_test")}, indent=1))
    print(f"\nsaved {pm.MODEL_PATH.name} ({pm.MODEL_PATH.stat().st_size} bytes) and {pm.METRICS_PATH.name}")


if __name__ == "__main__":
    main()
