# J26-IT-461

# Proactive Food Waste Prevention System

This project is a final-year research and implementation project titled: **“A Proactive AI-Based Food Waste Prevention System for Restaurants.”** The system is designed to help restaurant managers reduce food waste by forecasting ingredient demand, planning food preparation more accurately, tracking stock risk, and supporting data-driven purchasing decisions.

The solution follows a three-component architecture:

- Component 01: Demand Forecasting and Preparation Planning
- Component 02: Inventory Risk and Waste Intelligence
- Component 03: Surplus Bidding and Demand Fulfillment

This repository includes both the frontend and backend implementations for the system, with Component 01 fully represented in the application flow.

## Project Overview

Food waste is a major operational issue in the restaurant industry. Restaurants often overproduce dishes because demand can vary due to seasonality, customer counts, weather, holidays, and daily sales patterns. This project introduces a proactive approach that combines:

- demand prediction,
- ingredient-level planning,
- stock optimization,
- expiry and risk monitoring,
- waste reduction suggestions.

The goal is not only to reduce waste but also to improve financial efficiency by preparing the right quantity of food at the right time.

## System Architecture

### Frontend
- React + Vite
- User-facing dashboard for restaurant planning
- Interactive pages for demand forecasting, inventory risk, and bidding for surplus stock

### Backend
- FastAPI application
- Python services and ML forecasting logic
- SQLAlchemy database support
- Forecast APIs for ingredient prediction and purchase planning
- Security and admin access protection

## Component 01: Demand Forecasting and Preparation Planning

### Overview of Component 01
Component 01 focuses on the first stage of the system: converting restaurant demand signals into practical cooking and preparation recommendations.

It works as a pipeline:

1. Demand-related data is collected (historical sales, estimated customer counts, weather conditions, holidays, and date-based patterns).
2. Dish-level predictions are generated for the selected day.
3. Ingredient totals are calculated from the recipe mix for each predicted dish.
4. A preparation recommendation is generated for the kitchen team.
5. The system shows whether the planned production is above, within, or below forecast demand.

This component is aligned with the project objective of reducing unnecessary overproduction before food is prepared.

## Frontend Details for Component 01

The frontend provides an interactive user interface for Component 01 through the Demand Forecast page.

### Main frontend features
- Forecast date selection
- Dish-by-dish demand comparison using historical vs predicted values
- Preparation quantity controls per dish
- Ingredient requirement calculation based on recipe mix
- Shared ingredient aggregation
- Weekly demand outlook panel
- Buffer and planning summary dashboard

### Frontend files related to Component 01
- `frontend/src/pages/DemandForecastPage.jsx`
- `frontend/src/components/IngredientForecastPanel.jsx`
- `frontend/src/components/WeeklyOutlookPanel.jsx`
- `frontend/src/data/mockData.js`
- `frontend/src/components/Shared.jsx`

### What the Component 01 frontend does
The frontend allows the restaurant manager to:

- choose a forecast date,
- view predicted portions for each dish,
- adjust kitchen preparation quantities,
- compare predicted demand with planned prep,
- see combined ingredient requirements,
- understand how demand signals influence the forecast.

The user interface presents the forecast as an operational planning tool rather than a raw data screen, making it practical for kitchen decision-making.

## Backend Details for Component 01

The backend implements the intelligence behind the Component 01 workflow.

### Backend components used by Component 01
- `backend/app/api/routes/forecast.py`
- `backend/app/ml/consumption_model.py`
- `backend/app/services/menu_planner.py`
- `backend/app/schemas/forecast.py`

### Forecast API endpoints
The backend exposes several API routes for forecasting and planning:

- `GET /api/forecast/options`  
  Returns available restaurants, weather options, ingredients (from the usage table), and the saved test results: `metrics` (`usage_rate_metrics.json`) with the method comparison (`model_comparison.json`) as `metrics.comparison`. A missing file gives `null` and the page still works.

- `POST /api/forecast/consumption`  
  Calculates ingredient use for a selected restaurant, date and number of customers. Each ingredient comes back with `predicted_qty` and the likely use before any safety buffer (`low_qty`, `high_qty`).

- `GET /api/forecast/dishes?restaurant_name=...&start_date=...&weather=...&holiday_dates=...&days=7`
  Admin only. Returns, for 1 to 14 days, the portions of the five menu groups (`predicted`, likely `low` and `high`), the portions of the 18 dishes (`expected` and `suggested`), and the effects (weekday, weather, holiday, season) as factors against an average day. The weather counts for every day; `daily_weather` (one value per day, separated by commas) replaces `weather`. A holiday counts only on its own day: the dates in `holiday_dates` (separated by commas, empty for none), which replace the single `holiday_date`. A wrong date gives 422. Also returns `metrics` (`dish_metrics.json`, or `null` if missing). An unknown restaurant or weather gives 422; a missing or broken model file gives 503.

- `POST /api/forecast/stock-plan`  
  Calculates the ingredient stock required and shows how much should be purchased to meet expected demand.

- `POST /api/forecast/weekly`  
  Generates a multi-day weekly forecast range for ingredient demand.

### Ingredient forecast: use per customer x customers
The ingredient forecast is a calculation:

```
amount = average use per customer (restaurant + ingredient) x expected customers
```

- The expected customers come from the Ridge Regression customer model (`backend/app/ml/customer_model.py`) or from the number the user types. Date, weather and holiday change the ingredient amounts only through this customer number.
- The average use per customer is read once from `backend/model/consumption/usage_rates.csv` (15 restaurants x 32 ingredients: `restaurant_name`, `ingredient_name`, `unit`, `qty_per_customer`). `/consumption` and `/stock-plan` share one function (`forecast_amounts` in `consumption_model.py`), and the amount is never below 0. The ingredient names and units come from this table. If the table is missing or broken, the forecast endpoints answer 503.
- The likely use (`low_qty`, `high_qty`) is the forecast times `range.low` and `range.high` from `usage_rate_metrics.json`. It is the use before any safety buffer. The safety buffer is chosen on the page.
- The ingredient forecast does not load a trained model file. Only the customer model (Ridge Regression) is loaded, for the customer numbers.

Files:

- `backend/train_usage_rates.py` builds `usage_rates.csv` and `usage_rate_metrics.json` from the dataset zip. With `--compare` it also writes `model_comparison.json` (slow: it trains Random Forests). Run it from the `backend` folder: `python train_usage_rates.py path/to/datasets.zip --compare` (needs `requirements-train.txt`).
- `backend/model/consumption/usage_rate_metrics.json`: test results on three time periods (with the real and with the predicted customers), the likely range, and what each safety buffer (0 to 20%) meant in the tests (how often an ingredient ran short and how much was left over).
- `backend/model/consumption/model_comparison.json`: the per-customer method against Gradient Boosting, Random Forest and the 7-day average on the same three periods, using the real customer number of each day. On this dataset the per-customer method had the lowest error, so the app uses it.

Daily figures in the dataset are estimates, not recorded sales. The test results show how the methods compare on this dataset; they do not prove real-world accuracy. If the table is rebuilt from real records, run the script again and the results change with it.

### Dish forecast: a model for menu groups, a fixed split for dishes
The Dish plan tab uses a Poisson Regression (`backend/app/ml/dish_model.py`) that predicts the portions of five menu groups (rice and curry, fried rice, kottu and roti, short eats, drinks) for a restaurant, weekday, weather, holiday and time of year. It does not use the customer number.

```
group portions = base[restaurant][group] x exp(weekday + weather + holiday
                 + season_sin x sin(a) + season_cos x cos(a) - season_mean),  a = 2 pi x day of year / 365.25
```

- Only the group forecast is machine learning. A fixed table (`dish_shares.json`) then splits the groups into the 18 dishes of the page. The shares, the biryani numbers (biryani is not in the sales data; it is a share of the fried rice forecast) and the recipes are sample assumptions. They are not predicted by the model. Rice and curry and drinks are not split into dishes.
- Dish portions are whole numbers that add up to their group (rounded total, every dish rounded down, the missing portions go to the largest remainders). Suggested portions are the larger of the expected portions and the exact portions plus a safety buffer of 8% (one constant, `SUGGESTED_BUFFER_PERCENT`), rounded up.
- The likely range of a group grows with its size (`range` in `dish_model.json`).
- `backend/train_dish_model.py` trains the model and writes `dish_model.json` and `dish_metrics.json` from the dataset zip (run it from the `backend` folder: `python train_dish_model.py path/to/datasets.zip`, needs `requirements-train.txt`). `dish_shares.json` holds the split.
- `backend/model/dishes/dish_metrics.json` has the test results on three time periods for the Poisson Regression, the customer model times the average per customer, Gradient Boosting, Random Forest and two simple averages, with the average error as a percentage of the portions sold, and how often the results were inside the likely range.
- The Demand forecast page asks `GET /api/forecast/dishes` once for the seven days of the day strip. Typed portions belong to one restaurant and one date. If the request fails, the page says so and offers "Try again"; it never shows sample numbers instead.

Daily sales in the dataset are estimates, not recorded sales. The results show how the methods compare on this dataset; they do not prove real-world accuracy.

The `menu_planner.py` logic then converts predicted ingredient demand into dish-level stock planning by calculating:

- dish availability from existing inventory,
- ingredient shortfall,
- purchase quantities needed to satisfy target portion counts,
- how many portions each dish can be fully prepared from current stock.

This connects the prediction model to actionable operational decisions.

## Component 01 Workflow Summary

The complete flow of Component 01 is:

Demand signals → dish prediction → ingredient totals → preparation recommendation → stock planning and purchasing guidance

This makes the component a core decision-support engine for reducing waste before ingredients are prepared and consumed.

## Component 02: waste risk model

A Random Forest classifier estimates the chance that a stock batch will be partly wasted (more than 2% of the delivery thrown away). It scores batches that have stock, are not expired and expire within 7 days. The chance is shown beside the rule score on the Stock risk tab; the rule score is separate and stays the baseline.

The 8 inputs:

1. `days_to_expiry`: days until the batch expires
2. `batch_age_days`: days since it was received
3. `remaining_share`: stock left divided by the quantity received
4. `days_of_cover`: days the batch would last at the expected daily use
5. `cover_ahead_days`: days of earlier-expiring stock that is used first
6. `projected_unused_share`: share of the batch expected to be unused at expiry
7. `recent_waste_share`: waste in the last 30 days compared with 30 days of expected use
8. `weekend_days_left`: Saturdays and Sundays up to the expiry date

Results on the test part (21,020 rows, 6,215 batches). Alert limits were chosen on the validation part.

| Method | Alert limit | AP | Precision | Recall | F1 | Brier |
|---|---|---|---|---|---|---|
| Days to expiry only | 1 day or less | 0.165 | 0.196 | 0.378 | 0.258 | - |
| Rule score, best limit | 58 | 0.316 | 0.455 | 0.542 | 0.495 | - |
| Rule score at 70 or more | 70 | 0.316 | 0.462 | 0.376 | 0.414 | - |
| Logistic Regression | 0.334 | 0.791 | 0.733 | 0.697 | 0.714 | 0.0307 |
| Random Forest (used in the app) | 0.406 | 0.797 | 0.811 | 0.657 | 0.726 | 0.0304 |
| XGBoost (comparison only) | 0.418 | 0.811 | 0.826 | 0.664 | 0.736 | 0.0288 |

XGBoost scored slightly higher than the Random Forest, and Logistic Regression is almost as good. To repeat the comparison: `pip install -r requirements-train.txt`, then `python train_waste_model.py` in `backend`. The app itself does not need XGBoost.

Based on Kalpana's Hotel menu data. The hotel supplied one list of 49 items. All daily figures, deliveries, expiry dates and waste were made by a computer program, not recorded. Results test the method and do not prove real-world accuracy.

## Component 03: surplus pricing and bidding

Meals that would be wasted are sold in a short, timed auction. The highest bid when the time runs out wins.

### How it works
1. The admin opens **Bidding** and offers a pack of portions: a leftover meal, or a dish cooked from stock at risk. Staff must confirm that the food is safe until the collection time.
2. Customers sign in, see the live countdown and bid. Every bid is saved in the database.
3. When the time runs out the highest bid wins. The winner sees a pickup code, pays at the restaurant and collects the meal.
4. The admin marks the meal as collected. Only then does the money count as recovered.

### Rules (checked on the server)
- Prices are for the whole pack. Bids go from the starting price (at least 20% of the normal price) to 70% of it. A bid of 70% wins at once.
- A bid must be a whole number of rupees and higher than the highest bid. Two bids can never be equal. Admin accounts cannot bid.
- The usual window is 9:00 to 9:15 PM. The admin can also start at once, for 2 minutes to 1 hour.
- The listing row is locked while a bid is checked, and the time is read from the server after the lock, so late or simultaneous bids cannot slip in.
- The state (upcoming, live, won, unsold) is worked out from the times and the bids. No background job has to run at closing time.
- Other customers appear only as `Customer #01`. The admin sees the winner's name and contact details.

### Link with Component 02
`GET /api/auctions/manage/suggestions` proposes dishes that use stock expected to be left over at expiry, if it expires within 3 days or the waste risk model gives an alert. Offering such a dish takes its ingredients from stock, first-expiring first. Stock that expires before the collection day is never used. If the dish was not cooked, cancelling can put the ingredients back.

### API (`/api/auctions`)
| Route | Who | Purpose |
|---|---|---|
| `GET /public` | everyone | open and coming meals, without bidders |
| `GET /api/auctions`, `POST /{id}/bids` | customers | meals with bids; place a bid |
| `GET /manage`, `POST /manage` | admin | all listings of 30 days and the summary; offer a meal |
| `GET /manage/suggestions` | admin | dishes that use stock at risk |
| `POST /manage/{id}/cancel`, `POST /manage/{id}/collected` | admin | cancel; paid and collected |
| `WS /live` | signed in | says "changed", then the page loads the data again |

Files: `backend/app/services/auctions.py` (rules), `backend/app/api/routes/auctions.py`, `backend/app/models/auction.py`, migration `0002_surplus_auctions.py` (tables `surplus_listings` and `surplus_bids`), `frontend/src/pages/SurplusAdminPage.jsx`, `SurplusBiddingPage.jsx`, `frontend/src/hooks/useAuctionFeed.js`.

There is no online payment and no AI price recommendation yet. Listings and bids are kept with their times and prices so that such a model could be trained later.

## Repository Structure

```text
J26-IT-461/
├── README.md
├── backend/
│   ├── app/
│   ├── model/
│   ├── tests/
│   └── requirements.txt
├── docs/
│   └── database-design.md
├── frontend/
│   ├── src/
│   ├── package.json
│   ├── index.html
│   └── README.md
└── .gitignore
```

## Local Setup

### Frontend setup
```bash
cd frontend
npm install
npm run dev
```

The frontend is usually available at `http://localhost:5173`.

### Backend setup
```bash
cd backend
pip install -r requirements.txt
alembic upgrade head
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

The backend API will be available at `http://localhost:8000`.

## Notes

- This project uses illustrative or simulated data in the frontend for demo purposes.
- Component 01 is the planning layer that helps restaurants move from raw demand signals to a practical kitchen plan.
- The backend and frontend work together to deliver a complete forecasting and decision-support experience.

## Conclusion

Component 01 is the foundation of the food waste prevention system. It demonstrates how AI-assisted forecasting can transform restaurant demand data into actionable preparation and purchasing decisions. By combining frontend usability with backend intelligence, the project supports smarter planning and helps reduce food waste at the source.
