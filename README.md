# CheckBack

## Quick Start

Requires Python 3.12 (with [uv](https://docs.astral.sh/uv/)) and Node 22+.

```bash
git clone https://github.com/pateriyap02/CheckBack
cd CheckBack
uv venv --python 3.12
uv pip install -r requirements.lock
npm ci
npm run build
.venv/bin/python -m uvicorn server:app --host 127.0.0.1 --port 8765 --no-access-log
```

Then open http://127.0.0.1:8765 in your browser. On macOS you can instead double-click **Open CheckBack.command** after building.

For Angel One broker data, copy `.env.example` to `.env` and fill in your own `ANGELONE_API_KEY`, `ANGELONE_USER_ID`, and `ANGELONE_PIN`. Never commit `.env`.

Double-click **Open CheckBack.command** in Finder to start the app at http://127.0.0.1:8765. Leave its Terminal window open. Control-C stops a server started by this launcher. Strategies and server snapshots stay in this folder under data/. No live orders are supported.

## Workflow

1. Use **New strategy** to configure a Bollinger breakout, a price crossing its SMA, or a prior high/low channel breakout. Set the body filter to 0 to disable it. Additional rule families can be added in engine.py and app.tsx.
2. Select **Single stock** or **Bucket** under **Configuration → Trade universe**. Search by ticker or company name. Select a match with a click or the arrow keys and Enter. Escape cancels a search. Choose completed dates (up to 5 calendar years, using the 5Y shortcut or custom dates), fixed capital per trade and a brokerage model. These settings belong only to the backtest. Extra basis points per side default to zero.
3. **Sample** generates synthetic weekday candles, including possible holidays. It is only for interface testing. The initial preview is simulated. Select **Broker** for historical candles.
4. **Connect broker** currently supports Angel One SmartAPI. Confirm the broker first. Set ANGELONE_API_KEY, ANGELONE_USER_ID (Angel client code) and ANGELONE_PIN as environment variables (copy .env.example to .env and fill in your own values; never commit .env). Enter a current authenticator code only in the local dialog. The server checks the public IP with ipify and sends authentication to Angel One. Disconnect clears the in-memory token. Broker access, session validity and network restrictions depend on the account.
5. **Run backtest** saves a local snapshot under `data/`. Click a trade to locate its candles, or export the log. Matching broker candles can be reused offline across overlapping date ranges. Never publish data/, .env or any credentials file.

## Stock buckets

Choose **Bucket** to start with the current stock. Add more through **Add stocks**, remove a symbol with its × button or choose **Clear all**. Give the group a name and choose **Save bucket** to reuse it with other strategies. The saved list holds only its name and stocks. You can change the list or delete it without changing old results. **Run bucket** also works without saving the list first.

- **Per stock** uses the entered amount independently for each stock. For example, three stocks at ₹1,00,000 each start with ₹3,00,000 in total.
- **Split equally** divides one budget among all stocks in whole rupees. Any remainder stays in starting equity as unused cash. Each stock has a fixed allocation, with no compounding or transfers between stocks. Positions can overlap. Charges follow the single-stock model and are rounded separately for each stock.
- The same strategy snapshot, timeframe, dates, data source, entry window, direction and costs are applied to every stock. Broker data is checked one symbol at a time. A missing instrument or unusable series stops the run and identifies the stock. Stocks with zero trades remain in the results and keep their allocation. Expand **Candle coverage by stock** for actual and expected counts, holidays and repairs.
- **View results** switches between the entire bucket and individual stocks. Net P&L, win rate, ratios, charges, drawdown, equity, Monte Carlo and the trade log follow this selection. The bucket combines exits at the same time before measuring drawdown. Ratios and Monte Carlo use individual trades. Monte Carlo resamples historical trades without modelling simultaneous positions or stock correlations.
- Select **Price** to choose a stock for its candle chart, or click a trade to open its exact entry. Changing the price chart alone keeps the whole bucket selected. The CSV includes each trade’s symbol and all pages of the selected log.

Select a browser-saved list and **Save to CheckBack** to move the list into the local database. Existing browser runs stay in that browser. Restart CheckBack to activate updated server checks. The server retains chart data for the three latest bucket previews and separately preserves charts for each saved bucket run.

## Checking candle data

Select **Broker** to use Angel One data. The app matches the selected NSE ticker and series, then uses the strategy’s default candle size unless a different timeframe was selected. A missing broker connection or unavailable history never substitutes synthetic prices. Finish choosing a stock before requesting a preview. When the configuration changes, the previous metrics are hidden until the results match.

**Broker** results require every expected close at both the source and selected timeframes. This includes opening and closing bars, entire trading days and candles used before the entry window. CheckBack checks each stock independently against its own schedule, even when the same dates are missing for the whole bucket. An unresolved gap stops the run, reports the stock and first missing IST close, and discards partial results. A suspension, a date before listing or even a period with no trades can cause this. Connect Angel One to retry missing data, or choose dates with full coverage. Previously saved runs keep their original data and need to be rerun for these checks.

Open the instrument line in **Results** for source and selected counts, actual range, holidays, records outside continuous trading and any recovered sessions. **Complete** means the scheduled timestamps and OHLCV checks passed. It does not certify exchange-level price accuracy, historical corporate-action adjustments or broker revisions. Click **Price** to inspect individual candles.

- New batches identify the NSE symbol, series, interval, requested range and row count. Older equity caches use the original filename and candle validation. CheckBack validates price ranges, timestamps, duplicates, finite values and nonnegative volumes. It chooses complete trading days from overlapping caches, newest first. It never fills a missing price or volume, combines partial versions of a day, or splits a larger candle.
- While connected, CheckBack requests outstanding sessions and retries incomplete dates. Five-minute data can also be rebuilt from complete one-minute sessions. Every group must contain all five actual rows. Daily runs use separate broker daily bars. The strategy and entry, direction and cost settings are applied independently of these data checks.
- The offline NSE calendar in `nse_calendar.json` and `market_sessions.py` covers December 2021 through December 2026. It uses NSE cash-market trading dates, [holidays](https://nsearchives.nseindia.com/content/circulars/CMTR71775.pdf), special weekend openings, [split sessions](https://nsearchives.nseindia.com/content/circulars/MSD60677.pdf), [Muhurat hours](https://archives.nseindia.com/content/circulars/CMTR76941.pdf) and the [RELIANCE special opening](https://archives.nseindia.com/content/circulars/CMTR57524.pdf). Evening-only sessions outside the app’s 09:15–15:30 IST window are included only in daily mode. Outside the calendar snapshot CheckBack expects ordinary weekdays. Update the calendar for additional holidays, special trading dates and stock-specific exceptions.
- From 3 August through 4 December 2026, eligible stocks ended continuous trading at 15:15 IST under the [NSE closing auction schedule](https://nsearchives.nseindia.com/web/mediaattachment/2026-10/FAQs_on_Closing_Auction_Session_CAS_in_the_CM_and_changes_in_FO_Segment_ver3_20261023220345.pdf). The app excludes separate auction prints from intraday signals. Continuous trading returned to 15:30 on [7 December](https://nsearchives.nseindia.com/web/mediaattachment/2026-11/FAQs_for_CM_and_FO_FOR_CAS_2.0_20261109152618.pdf). Eligibility comes from archived [daily NSE security files](https://archives.nseindia.com/content/cm/NSE_CM_security_13112026.csv.gz) and [stock futures records](https://archives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_20261028_F_0000.csv.zip) around membership changes.

## Simulation assumptions

The supplied Intraday BB uses a 20-bar mean with 2 population standard deviations, a minimum 2/3 body fraction, both sides and a 50-bar exit SMA. Indicators warm up within the requested interval and carry across sessions. A bar needs both entry and exit indicators. No candles are fabricated for broker gaps. Verify coverage with the broker, especially around holidays, splits and incomplete days. The local stock list is a 13 December 2026 snapshot of [Nifty Total Market](https://www.niftyindices.com/indices/equity/broad-based-indices/nifty-total-market). The [NSE constituent file](https://archives.nseindia.com/content/indices/ind_niftytotalmarket_list.csv) contained 751 rows. Removing the dummy entry DUMMYINXGN left 750 distinct symbols. Each symbol and series matched the [Angel One instrument list](https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json) at import. The list includes EQ, BE and RR series. It does not reconstruct historical index membership or guarantee data availability over the selected dates. Search runs locally. Broker requests cover only the stocks selected for the run.

The original Intraday BB uses five-minute bars with IST closing labels. The first eligible signal closes after 11:00. Fill at the following contiguous bar’s open, with its closing label no later than 14:00. The log uses that label, five minutes after the opening instant. One position at a time with whole shares and no leverage or compounding. Stops take priority and fill at the stop or worse opening price on a gap. The default stop is the signal extreme. A fill-candle stop can only apply from the following bar. SMA exits use the triggering close, an idealized fill. Square off at 15:00 or the scheduled close for a shorter session. Equity and peak-to-trough drawdown use realized net P&L only.

## Reading Results

Risk / reward compares the average losing trade with the average winning trade. A reading of **1 : 2** means the average win was twice the average loss. This measures realized outcomes. Profit factor divides total profits on winners by the absolute total of losses. Both use closed trades after the selected costs and exclude break-even trades. A dash means there is insufficient data for a ratio. Profit factor shows ∞ for wins with no losses.

Choose **Drawdown** beside **Price** and **Equity** on the backtest chart. The chart starts at the run's initial capital and tracks how far equity fell below its running peak after each closed trade. Switch between rupees and a percentage of that peak. The deepest drop can occur on different trades in each view. Hover, tap or use the arrow keys to inspect a trade. Sorting the trade log leaves the chart in execution order.

Under **Price**, toggle **Volume profile** or select 24, 36, 48 or 64 price bands. Panning, zooming and focusing a trade update the profile for the visible candles. Each candle's volume is spread uniformly between its low and high, so the distribution is an estimate. The amber line marks the midpoint of the busiest band (point of control, or POC). The highlighted area expands from this band to cover at least 70% of visible volume. The profile uses market candles regardless of which trades are selected. It has no effect on signals or fills.

## Development

Use Python 3.12 with uv and Node 22+ on macOS. Run these in CheckBack to rebuild.

    uv venv --python 3.12
    uv pip install -r requirements.lock
    npm ci
    npm run build
    .venv/bin/python -m unittest -v
    .venv/bin/python -m uvicorn server:app --host 127.0.0.1 --port 8765 --no-access-log

Local storage uses DuckDB, JSON snapshots and Parquet. Run only one server process. The app uses TradingView Lightweight Charts (https://www.tradingview.com/), licensed under Apache 2.0. See node_modules/lightweight-charts/NOTICE.

## Backtest charges

Flat ₹20 per executed order is the default. Zerodha intraday uses the lower of ₹20 or 0.03% separately for each order. Both use the [NSE equity intraday charges](https://zerodha.com/charges/) for all dates. STT is 0.025% on sells, stamp duty 0.003% on buys, NSE including IPFT 0.00307% on turnover, SEBI ₹10 per crore, GST 18% on brokerage plus NSE and SEBI. Daily STT and stamp duty round to rupees, other totals to paise. Charges are estimates for normal self-directed orders. Historical rates, contract-note rounding and special broker services can differ. Custom bps only preserves the old setting without statutory fees. Saved runs remain unchanged.

## Upload a Python strategy

Choose **New strategy → Upload Python → Upload .py file**. You can paste Python, load an example, or download [ema_cross.py](examples/ema_cross.py) as a template. **Check script** validates the format and reports a line number for unsupported code. Choose **Settings** to change detected parameter defaults, indicator periods and conditions, then **Python** to review the source. **Reset these edits** restores the source from when you opened Settings. **Save strategy** writes a local copy. To edit later, choose **Strategies → Edit**. **Save as copy** keeps the original, and **Download .py** exports the current editor contents. CheckBack never writes to the uploaded file.

The local interpreter reads a restricted, vectorized Python format. It does not import or execute uploaded modules. Files must be UTF-8, at most 24,000 characters and 400 lines. Use one function named `strategy` or `generate_signals`. Its first argument contains the selected stock's open, high, low, close and volume columns in chronological order. Provide numeric or boolean defaults for additional parameters.

```python
def strategy(df, period=20):
    close = df["close"]
    average = close.rolling(period).mean()
    return {
        "long_entry": close > average,
        "long_exit": close < average,
        "plots": [average],
    }
```

- Return a dictionary of boolean series with at least one of `long_entry` or `short_entry`. Exits are `long_exit` and `short_exit`. The optional `plots` list supplies up to three price chart overlays. You can also assign signal columns and return the dataframe. Alternatively, return a numeric series or a `signal` column representing the desired position on each bar. Use 1 for long, −1 for short and 0 for flat.
- Supported calculations include arithmetic, comparisons, `&`, `|`, `~`, `shift`, `diff`, `pct_change`, `abs`, `isna`, `notna`, `fillna`, `rolling` with mean, sum, min, max or std, and `ewm(span=..., adjust=False).mean()`. Use periods of 1–5000 bars. Negative shifts and centered windows are rejected. CheckBack recognizes `np.where`, `np.abs` and the signal dictionary form of `pd.DataFrame`. Other packages, arbitrary function calls, loops, file operations, broker access and custom order sizing are unsupported.
- Market orders fill at the next bar’s open. Opposite entries reverse a position. Conflicting long and short entry signals on the same bar stop the run. Intraday positions close at session end and pending orders expire. Overnight uses daily candles. Capital, costs, direction, timeframe overrides and intraday entry filters stay in Configuration. A bucket uses the same saved source independently for each member.

## Import a Pine strategy

Choose **New strategy → Paste Pine Script**. Paste a script with a strategy declaration or load the example, check the script, then save. Reopen the source from Strategies. It stays in the local database and in saved run snapshots.

The local interpreter supports a subset of Pine syntax. It reads OHLCV, simple inputs using their defaults, numeric lookbacks, comparisons, arithmetic, boolean conditions, simple if blocks, SMA, EMA, RSI, standard deviation, Bollinger Bands, highest, lowest and crosses. It handles market entries, closes and reversals. The first three plot series can appear on the price chart. Unsupported commands such as strategy.exit and request.security are rejected. Limits include 24,000 characters, 400 lines and 24 order commands.

Backtest capital and fees take precedence over script settings. A signal fills at the next available bar open. One position is allowed. A reversal closes the old position and opens the new one. In intraday mode, positions close at the last available candle each day and pending signals expire. Results can differ from TradingView. Existing builder strategies retain their own rules and times.

## Backtest overrides

**Backtest settings** are independent of the selected strategy. You can change symbols, data sources, dates, capital, brokerage, taxes, extra costs, candle intervals, trade direction and entry times without editing the rule builder, Pine or Python source. Each saved run keeps a snapshot of the original rules alongside the run settings. Only the strategy editor saves changes to the strategy library.

Selecting a strategy starts with its own direction, entry times and candle size. Choosing **Long only**, **Short only**, **Both** or an entry window previews the current configuration, including any changes to the symbol, dates, interval and costs. **Run backtest** saves the selected filters with the run.

Open **Results → Compare long and short totals** to check counts, gross P&L, charges and net P&L for the same configuration. Explicit direction filters use the trades from **Both**, preserving each fill, exit and share of rounded daily charges. Long and short totals therefore add up exactly to Both. The trade log, CSV, equity, drawdown, win rate, ratios and Monte Carlo use only the selected trades. A builder strategy with a one-sided default follows that default until you explicitly choose a direction.

Intraday entry windows include both endpoints using the selected candle close labels. All day explicitly overrides the strategy's entry window. For the rule builder, the selected direction replaces its direction setting. The original square-off still applies to trades entered by that time. Entries explicitly allowed after square-off exit by session end if still open. Other exits and stops remain active.

Pine and Python reversals keep both legs during simulation. The filter then selects closed trades by their entry side. A script with no short entries produces zero short trades. Capital and pricing remain backtest settings.

**Restore strategy defaults** resets the timeframe, direction and entry window. Existing snapshots stay unchanged. Rerun older configurations to use the updated direction totals and volume profile.

### Adding backtest controls

Add new run inputs to `BacktestSettings` in `backtest-config.ts` and `engine.py`. Put optional filters in `Filters` and `Overrides` and define their inactive defaults. Keep chart and reporting controls local to their views. Resolve conflicts for the run without assigning to `rules`. The strategy editor and `strategySnapshot` include strategy fields only. Use `node --test backtest-config.test.mjs` and `.venv/bin/python -m unittest test_config_isolation` to verify both strategy types and snapshot isolation.

## Configuration for each run

Each rule-builder, Pine or Python strategy has a **Default candle timeframe**. Existing strategies without this setting use 5 minutes. Under **Configuration → Candle timeframe**, leave **Strategy default** selected to follow the strategy. Choosing another size overrides only this backtest. Switching or saving strategies returns to the selected strategy’s default. The timeframe changes the candle size and leaves indicator periods and script text unchanged.

Available candles are 1, 2, 3, 5, 10, 15, 20, 30, 45, 75 and 90 minutes, 1, 2, 3 and 4 hours, and 1 day. Choose a timeframe and press **Run backtest**. With **Broker**, 1–3 minute charts use real one-minute candles downloaded in up to 30-day batches. Other intraday charts use the existing five-minute data. Daily charts use separate one-day candles. Each source resolution has its own cache. A new resolution may require a broker connection even for previously cached dates. See [Angel One’s Historical API](https://smartapi.angelone.in/docs/ResponseStructure) for the source intervals and request limits.

Intraday groups start at each continuous session opening, normally 09:15 IST. The last bar ends at the scheduled close and may be shorter. A missing source candle blocks broker results. Scheduled square-offs use source prices only through the cutoff, with the price-chart marker on the containing candle. Entry windows use the selected candle’s close label. A window without a matching label produces no entries.

Choose **Configuration → Trade mode → Overnight** for a single stock or a bucket. This selects **1 day** for the backtest. Selecting **1 day** directly also enables Overnight. **Intraday** returns to the preceding intraday timeframe and entry window. For a strategy with a daily default and no previous intraday selection, switching to Intraday starts at five minutes. Changing strategies or restoring defaults clears these temporary choices.

**Overnight** uses daily closes to evaluate signals and the next available session’s open for entries. Intraday entry times and forced square-offs do not apply. Direction filters, builder stops and SMA exits, and script close and reversal orders still apply. An open position at the end of the dataset closes at the final available close. **Results** counts trades held overnight when entry and exit fall on different dates. Trades can still exit on their entry date. Stored daily timestamps use the session date with a 15:30 IST candle label. Short positions are simulated. The selected pricing is still the backtest estimate and does not model delivery, borrowing or overnight costs.

**Assume zero brokerage and taxes** excludes every charge, including extra basis points. Uncheck it to use the configured pricing again. Saved runs keep these settings separately from strategy rules. Older runs default to five minutes with their existing cost model.

## Explore Monte Carlo simulations

The simulation uses the closed trades and costs from the displayed result. Each path contains the same number of trades as the backtest. Choose 1,000, 5,000 (default), 10,000 or 25,000 paths. The three sampling methods answer different questions.

- **Resample trades** draws independently with replacement. A trade may repeat or be skipped.
- **Shuffle order** uses every trade once. Final P&L stays fixed while the timing of losses and the size of drawdowns can change.
- **Blocks of 3** and **Blocks of 5** draw consecutive groups with replacement to keep short streaks together. The last group is trimmed to fit. A block must be shorter than the backtest.

**P&L paths** shows the middle 50% and 90% of net outcomes at up to 240 checkpoints. The purple and dashed amber lines track the original backtest after and before charges. Show up to 100 individual paths, or use **Inspect path** to replay any numbered sequence, including the one with the largest drawdown. The trade numbers in the replay refer to the original execution order. **Final P&L** and **Max drawdown** show the distributions across all paths. Drawdown uses every trade between checkpoints.

**New combinations** changes the random seed. Reset restores the first set. Raising the path count keeps earlier paths in the same set. Paths may repeat. Sampling uses fixed rupee P&L with the original costs and assumes no compounding or capital constraints. These are scenarios based on observed trades. They do not estimate outcomes from trades outside the sample.

## Review and open trades

In Trade log, choose Latest first, Highest profit or Highest loss. Rankings use net P&L with the largest gain or the largest loss first. A P&L sort carries into the CSV. Latest first retains chronological CSV output. Chart, drawdown and Monte Carlo inputs keep their original order.

Select a trade to focus its entry, or click a candle on the price chart. The range below the chart shows the selected candle in IST. Without a selection the button targets the last candle. **Open in TradingView** launches a separate signed-out Chrome window on this Mac and uses the TradingView Go to date dialog to navigate to that candle's opening time. The helper passes the NSE symbol and interval in the link and enters the date and time on TradingView. It uses Node.js 26 and Playwright with installed Google Chrome. The broker login and strategy are not sent to TradingView.

The last hourly candle opens at 15:15 IST. TradingView history limits, non-trading dates and website changes may prevent a jump. For manual navigation, use the displayed opening time with the chart set to the exchange time zone. Simulated bars do not reproduce real prices.
