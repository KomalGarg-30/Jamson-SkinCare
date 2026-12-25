"use client";

export function PrintButton() {
  return <button className="button-primary print:hidden" onClick={() => window.print()}>Print receipt</button>;
}
