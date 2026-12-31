// SPDX-License-Identifier: MIT
import type { LocatedRecord } from '@plaindo/gtdtxt-core/models/collection';
import { isContextToken, isProjectToken, metadataToken } from '@plaindo/gtdtxt-core/parser/tokens';
import { isEnergyContext } from '@plaindo/gtdtxt-core/rules/energy';

const linkFields = new Set(['url', 'file', 'path', 'id', 'parent', 'after', 'area']);
const planningFields = new Set(['est', 'rec', 't']);

export function OriginalGtdLine({ line, file, record }: {
  line: string;
  file: LocatedRecord['file'];
  record: LocatedRecord['record'] | null;
}) {
  // Use the parsed prefix positions so date-shaped words in the description stay plain.
  const priorityAt = Number(!!record && record.status !== 'open');
  const leadingDates = Number(!!(record?.closureDate || record?.invalidLeadingDates?.closureDate))
    + Number(!!(record?.creationDate || record?.invalidLeadingDates?.creationDate));
  const prefixLength = priorityAt + Number(!!record?.priority) + leadingDates;
  let tokenIndex = 0;

  return <figure className="gtd-source">
    <figcaption>Original GTD.txt line</figcaption>
    <pre className="gtd-source-line" aria-label="Original GTD.txt line">
      {Array.from(line.matchAll(/(\S+)|\s+/gu), ({ 0: text, 1: token, index }) => {
        if (!token) return text;
        const position = tokenIndex++;
        const field = metadataToken(token, file);
        const tone = record?.priority && position === priorityAt ? 'priority'
          : position < prefixLength ? 'metadata'
          : isProjectToken(token) ? 'project'
          : isContextToken(token) ? isEnergyContext(token.slice(1)) ? 'planning' : 'context'
          : field?.key === 'due' ? 'due'
          : field && planningFields.has(field.key) ? 'planning'
          : field && linkFields.has(field.key) ? 'link'
          : field ? 'metadata' : undefined;

        return tone ? <span key={index} data-tone={tone}>{text}</span> : text;
      })}
    </pre>
  </figure>;
}
