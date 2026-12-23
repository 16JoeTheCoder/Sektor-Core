import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { Reorder, useDragControls } from "motion/react";
import { type ReactNode } from "react";
import { IconButton } from "../ui/kit";

export interface RowHandle { grip: ReactNode; buttons: ReactNode }

function Row({ id, index, count, label, disabled, onStep, children }: { id: string; index: number; count: number; label: string; disabled: boolean; onStep: (delta: -1 | 1) => void; children: (handle: RowHandle) => ReactNode }) {
  const controls = useDragControls();
  const grip = (
    <span className="grid h-8 w-5 shrink-0 cursor-grab touch-none place-items-center text-dim hover:text-ink active:cursor-grabbing" onPointerDown={(event) => { if (!disabled) controls.start(event); }} aria-hidden><GripVertical size={16} /></span>
  );
  const buttons = (
    <>
      <IconButton label={`Move ${label} up`} icon={ChevronUp} disabled={disabled || index === 0} onClick={() => onStep(-1)} />
      <IconButton label={`Move ${label} down`} icon={ChevronDown} disabled={disabled || index === count - 1} onClick={() => onStep(1)} />
    </>
  );
  return <Reorder.Item as="li" value={id} dragListener={false} dragControls={controls} layout="position" transition={{ duration: 0.18 }} className="relative">{children({ grip, buttons })}</Reorder.Item>;
}

/** Drag by the grip, or use the arrow buttons. `onReorder` receives `order[next] = previous index`. */
export function SortableList({ ids, labels, onReorder, disabled = false, className, children }: { ids: string[]; labels: string[]; onReorder: (order: number[]) => void; disabled?: boolean; className?: string; children: (index: number, handle: RowHandle) => ReactNode }) {
  const step = (index: number, delta: -1 | 1) => {
    const order = ids.map((_, i) => i);
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    order[index] = target;
    order[target] = index;
    onReorder(order);
  };
  return (
    <Reorder.Group as="ul" axis="y" values={ids} onReorder={(next: string[]) => onReorder(next.map((id) => ids.indexOf(id)))} className={className}>
      {ids.map((id, i) => <Row key={id} id={id} index={i} count={ids.length} label={labels[i] ?? "item"} disabled={disabled} onStep={(delta) => step(i, delta)}>{(handle) => children(i, handle)}</Row>)}
    </Reorder.Group>
  );
}
