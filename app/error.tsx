"use client";

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <div role="alert">
      <h1>This page stopped working</h1>
      <p>Nothing was sent to the blockchain by this error.</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
