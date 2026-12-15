// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
import './brand.css';

export function BrandHeading({ tabIndex }: { tabIndex?: number }) {
  return <h1 className="brand-heading" tabIndex={tabIndex}>PlainDo</h1>;
}
