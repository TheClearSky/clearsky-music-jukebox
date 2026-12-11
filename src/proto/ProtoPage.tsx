import { useParams } from 'react-router';
import { PROTOS, PROTOS_R3B, PROTOS_R3C, PROTOS_R3D, PROTOS_R3S, PROTOS_R3V, PROTOS_R3W, PROTOS_R3X } from './registry';

/** #/proto/<id>: one R3 prototype at full window size (screenshots, phone testing). */
export function ProtoPage() {
  const { id } = useParams();
  const all = [...PROTOS, ...PROTOS_R3B, ...PROTOS_R3C, ...PROTOS_R3D, ...PROTOS_R3S, ...PROTOS_R3V, ...PROTOS_R3W, ...PROTOS_R3X];
  const p = all.find((x) => x.id === id || x.id === `m3r3-${id}`);
  if (!p) return <p className="p-6 text-lilac">Unknown prototype. Try {all.map((x) => x.id).join(', ')}.</p>;
  const Body = p.render;
  return (
    <div className="h-full">
      <Body />
    </div>
  );
}
