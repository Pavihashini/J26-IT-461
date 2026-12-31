"""Checks one idea of the price model on REAL auctions: does the opening price decide how many people bid?

No public data set of real surplus food auctions was found. This uses 1,972 real eBay auctions
instead (Shmueli and Bruce, "Machine Learning for Business Analytics"). It holds only auctions
that sold, so it cannot train a "sold or not sold" model. It does say if a second person bid.
The file is not part of this project. Download eBayAuctions.csv.gz from
https://github.com/gedeck/mlba/tree/main/mlba/data-raw and run, from the backend folder:

    python check_real_auctions.py path/to/eBayAuctions.csv.gz
"""

import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

frame = pd.read_csv(sys.argv[1])
target = frame["Competitive?"].to_numpy()
categories = frame["Category"].astype("category").cat.codes
base = pd.DataFrame({"category": categories, "duration": frame["Duration"], "weekend": frame["endDay"].isin(["Sat", "Sun"]).astype(int)})
known, with_price = np.zeros(len(frame)), np.zeros(len(frame))
# All auctions of one seller rating stay together, because sellers list the same item many times.
for train, test in GroupKFold(5).split(base, target, frame["sellerRating"]):
    usual = frame.iloc[train].groupby("Category")["ClosePrice"].median()  # from the training part only
    price = frame["OpenPrice"] / frame["Category"].map(usual).fillna(usual.median())
    for table, answer in ((base, known), (base.assign(relative_open_price=price), with_price)):
        model = HistGradientBoostingClassifier(max_iter=100, learning_rate=0.05, max_leaf_nodes=8, random_state=0).fit(table.iloc[train], target[train])
        answer[test] = model.predict_proba(table.iloc[test])[:, 1]
print(f"{len(frame)} real auctions, {target.mean():.1%} had two or more bids")
print(f"ROC-AUC without the opening price: {roc_auc_score(target, known):.3f}")
print(f"ROC-AUC with the opening price:    {roc_auc_score(target, with_price):.3f}")
ratio = frame["OpenPrice"] / frame["Category"].map(frame.groupby("Category")["ClosePrice"].median())
groups = pd.cut(ratio, [0, 0.1, 0.3, 0.6, 1.0, np.inf], labels=["under 10%", "10-30%", "30-60%", "60-100%", "over 100%"])
print("Two or more bids, by opening price compared with the usual final price of the category:")
print(pd.Series(target).groupby(groups, observed=True).agg(["size", "mean"]).round(3).to_string())
