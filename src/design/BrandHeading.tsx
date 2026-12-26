// SPDX-License-Identifier: MIT
import './brand.css';

// @design-system A01
export function BrandHeading({ tabIndex }: { tabIndex?: number }) {
  return <h1 className="brand-heading" tabIndex={tabIndex}>PlainDo</h1>;
}
