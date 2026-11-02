/** Placeholder for a form while it loads. */
export function FormSkeleton({ fields }: { fields: number }) {
  return (
    <div className="flex flex-col gap-space-md animate-pulse" aria-hidden="true">
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="flex flex-col gap-1">
          <div className="h-3 w-24 rounded bg-surface-container-highest" />
          <div className="h-12 rounded-lg bg-surface-container-lowest" />
        </div>
      ))}
      <div className="h-12 rounded-full bg-surface-container-highest" />
    </div>
  );
}
