// SPDX-License-Identifier: MIT
import { BrandHeading } from '../../design/BrandHeading.tsx';

export function OpeningCollection({ problem }: { problem: string }) {
  return (
    <main className="shell">
      <BrandHeading />
      {problem ? <><p className="error" role="alert">{problem}</p>
        <button className="primary" onClick={() => window.location.reload()}>Retry</button></>
        : <p role="status">Opening collection…</p>}
    </main>
  );
}
