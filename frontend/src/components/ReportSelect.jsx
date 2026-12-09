import { Children, cloneElement } from 'react';
import { Select } from './ui';

const compare = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), undefined, { sensitivity: 'base', numeric: true });

function sortOptions(children) {
  return Children.toArray(children).map((option) => option.type === 'optgroup'
    ? cloneElement(option, {}, sortOptions(option.props.children))
    : option
  ).sort((a, b) => {
    // Keep the empty "All" or "Choose" option at the top.
    const emptyFirst = Number(b.props.value === '') - Number(a.props.value === '');
    return emptyFirst || compare(a.props.label ?? a.props.children, b.props.label ?? b.props.children);
  });
}

export default function ReportSelect({ options, children, ...props }) {
  if (options) {
    const sorted = [...options].sort((a, b) => compare(a.name ?? a.label, b.name ?? b.label));
    return <Select {...props} options={sorted} data-search />;
  }
  return <select {...props} data-search>{sortOptions(children)}</select>;
}
