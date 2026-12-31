// SPDX-License-Identifier: MIT
import { useEffect, useRef } from 'react';
import './field-loss-confirmation.css';

const fieldList = new Intl.ListFormat('en-GB');

function fieldName(field: string) {
  const [label, value] = field.split(' · ', 2);
  if (label === 'Calendar field') return value ?? 'calendar field';
  if (label === 'Estimate (minutes)') return 'estimate';
  if (label === 'Project' && value) return 'project ' + value;
  if (label === 'Creation date' && value) return 'creation date (' + value + ')';
  return label.toLowerCase();
}

export function FieldLossConfirmation({ fields, id, focusOnMount }: {
  fields: readonly string[];
  id?: string;
  focusOnMount?: boolean;
}) {
  const label = useRef<HTMLLabelElement>(null);
  useEffect(() => {
    if (focusOnMount) label.current?.focus();
  }, [focusOnMount]);

  return <label className="confirmation transfer-loss-confirmation" id={id} ref={label} tabIndex={-1}>
    <input key={JSON.stringify(fields)} type="checkbox" required />
    <span>Leave out {fieldList.format([...new Set(fields.map(fieldName))])}</span>
  </label>;
}
