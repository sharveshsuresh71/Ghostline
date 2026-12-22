import { Empty } from "../components/States";

/** Honest stand-in for screens not yet built. It states plainly that the screen is pending. */
export function NotYetBuilt({ name }: { name: string }) {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold text-slate-100">{name}</h1>
      <Empty title="This screen is not implemented yet">
        It is part of the remaining release work and is not functional in this checkpoint.
      </Empty>
    </div>
  );
}
