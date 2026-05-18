"use client";

import { useState } from "react";
import { PipelineRunner } from "./pipeline-runner";
import { FixtureBrowser } from "./fixture-browser";
import { GoldenDiff } from "./golden-diff";
import { findFixture } from "@/lib/fixture-catalog";

interface TestOrchestrationWorkspaceProps {
  allowed: boolean;
}

export function TestOrchestrationWorkspace({ allowed }: TestOrchestrationWorkspaceProps) {
  const [selectedFixture, setSelectedFixture] = useState<string | null>(null);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const fixture = findFixture(selectedFixture);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="lg:col-span-1">
        <FixtureBrowser
          onSelect={(name) => {
            setSelectedFixture(name);
            setResult(null);
          }}
          selected={selectedFixture}
        />
      </div>
      <div className="space-y-4 lg:col-span-2">
        {!allowed && (
          <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            Analyst, admin, or owner role required
          </p>
        )}
        <PipelineRunner fixture={selectedFixture} onResult={setResult} allowed={allowed} />
        {result !== null && <GoldenDiff result={result} golden={fixture?.golden} />}
      </div>
    </div>
  );
}
