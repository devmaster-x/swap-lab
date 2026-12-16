import type { Metadata } from "next";

export const metadata: Metadata = { title: "How it is built · Swap Lab" };

const STEPS = [
  ["Your wallet", "Signs the trade"],
  ["Pool contract", "Checks the limits and swaps"],
  ["Chain reader", "Collects every event"],
  ["Database", "Keeps the history"],
  ["These pages", "Update when the data changes"],
] as const;

/** What a visitor can check. An entry gets its result or link once there is a real one. */
const PROOF = [
  ["Contract tests", "To be published with the source code"],
  ["Random-input tests", "To be published with the source code"],
  ["Verified contract source", "Link added after deployment to the public test network"],
  ["Application source code", "Link added after publication"],
  ["Security audit", "Not audited"],
] as const;

export default function Page() {
  return (
    <>
      <h1>How it is built</h1>
      <ol className="flow">
        {STEPS.map(([title, text], index) => (
          <li key={title}>
            <b>
              {index + 1}. {title}
            </b>
            <span>{text}</span>
          </li>
        ))}
      </ol>
      <div className="two">
        <section className="card" aria-labelledby="proof-title">
          <h2 id="proof-title">Proof you can check</h2>
          <ul className="checks">
            {PROOF.map(([name, state]) => (
              <li key={name}>
                <span>{name}</span>
                <span className="tag">{state}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="card" aria-labelledby="limits-title">
          <h2 id="limits-title">What to know</h2>
          <ul className="checks">
            <li>Your wallet signs every trade and sends it straight to the contract. The data service and the chain reader (the event collector) only read. When it is switched on, the demo bot is the one program on the server that signs, with a test wallet of its own.</li>
            <li>The size limit holds for one trade. Many trades in a row can still move the price a long way.</li>
            <li>The owner can pause trading, change the limit and add tokens to the pool.</li>
            <li>The price comes from this pool only. It is a demo price.</li>
            <li>When switched on, a demo bot makes small trades from its own wallet so that the chart moves. Whatever it does is labelled “Demo bot”.</li>
          </ul>
        </section>
      </div>
      <p className="help">
        Price chart: TradingView Lightweight Charts™, Copyright (с) 2025 TradingView, Inc.{" "}
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
          tradingview.com
        </a>
      </p>
    </>
  );
}
