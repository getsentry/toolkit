export default function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-6">
      <p className="text-muted-foreground text-base">{children}</p>
    </div>
  );
}
