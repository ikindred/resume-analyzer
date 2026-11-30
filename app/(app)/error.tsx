"use client";

import { Button, Card } from "@/components/ui";

/** Route error boundary: a readable message and a retry, never the raw error text. */
export default function AppError({ reset }: { error: Error; reset: () => void }) {
  return (
    <Card className="p-6" role="alert">
      <h1 className="font-display text-2xl font-bold text-fg">Something went wrong</h1>
      <p className="mt-2 text-sm text-body">
        This page could not be shown. Check that the database is reachable and try again.
      </p>
      <div className="mt-4">
        <Button variant="primary" onClick={reset}>
          Try again
        </Button>
      </div>
    </Card>
  );
}
