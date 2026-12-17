// SPDX-License-Identifier: MIT
import './brand.css';

export function BrandHeading({ tabIndex }: { tabIndex?: number }) {
  return <h1 className="brand-heading" tabIndex={tabIndex}>PlainDo</h1>;
}
