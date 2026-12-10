import { useState, useEffect, useId, useRef } from 'react';
import { Tooltip } from 'react-tooltip';
import { AllowedDevices } from './types/types';
import { cn } from '@/lib/utils';

type SingleSelectInputProps = {
    label: string;
    addItem: (item: string) => void;
    allowedDevices: AllowedDevices;
    description?: string;
    required: boolean;
    className?: string;
    value: string;
};
export default function SingleSelectInput({
    label = '',
    addItem = () => {},
    allowedDevices,
    description = '',
    required = false,
    className = '',
    value,
}: SingleSelectInputProps) {
    const [inputValue, setInputValue] = useState('');
    const [dropdownVisible, setDropdownVisible] = useState(false);
    const [highlight, setHighlight] = useState(0);
    const listId = useId();
    const activeOption = useRef<HTMLLIElement>(null);
    const query = inputValue.toLowerCase();
    const matches = Object.keys(allowedDevices).filter((item) =>
        item.toLowerCase().includes(query),
    );
    // A name starting with the typed text comes before a match in the middle.
    if (query)
        matches.sort(
            (a, b) =>
                Number(b.toLowerCase().startsWith(query)) -
                Number(a.toLowerCase().startsWith(query)),
        );
    const index = Math.min(highlight, matches.length - 1);

    function openList() {
        if (!dropdownVisible) {
            setHighlight(Math.max(0, Object.keys(allowedDevices).indexOf(value)));
            setDropdownVisible(true);
        }
    }

    function closeList() {
        setInputValue('');
        setDropdownVisible(false);
    }

    function choose(item: string) {
        addItem(item);
        closeList();
    }

    useEffect(() => {
        if (dropdownVisible) activeOption.current?.scrollIntoView?.({ block: 'nearest' });
    }, [dropdownVisible, index, inputValue]);

    return (
        <div
            className={cn(
                'relative w-5/12 max-w-96 border-2 border-slate-300 rounded-lg mt-2 h-fit',
                className,
            )}
        >
            <p
                id={label + 'ParamInputTooltip'}
                className="text-sm pl-4 text-gray-500 border-b border-dashed border-slate-300"
            >{`${label} ${required ? '(required)' : '(optional)'}`}</p>
            <Tooltip
                anchorSelect={'#' + label + 'ParamInputTooltip'}
                children={<p className="whitespace-pre-wrap">{description}</p>}
                place="top"
                variant="info"
                style={{ maxWidth: '500px', height: 'fit-content' }}
                delayShow={400}
            />
            <input
                role="combobox"
                aria-label={label}
                aria-autocomplete="list"
                autoComplete="off"
                aria-expanded={dropdownVisible}
                aria-controls={dropdownVisible ? listId : undefined}
                aria-activedescendant={
                    dropdownVisible && index >= 0 ? `${listId}-${index}` : undefined
                }
                className="w-full p-2"
                placeholder={value || 'Type to find a device…'}
                value={dropdownVisible ? inputValue : value}
                onFocus={openList}
                onClick={openList}
                onBlur={closeList}
                onChange={(event) => {
                    setInputValue(event.target.value);
                    setHighlight(0);
                    setDropdownVisible(true);
                }}
                onKeyDown={(event) => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                        event.preventDefault();
                        if (!dropdownVisible) openList();
                        else
                            setHighlight(
                                Math.max(
                                    0,
                                    Math.min(
                                        matches.length - 1,
                                        index + (event.key === 'ArrowDown' ? 1 : -1),
                                    ),
                                ),
                            );
                    } else if (event.key === 'Enter') {
                        event.preventDefault();
                        if (dropdownVisible && index >= 0) choose(matches[index]);
                        else if (!dropdownVisible) openList();
                    } else if (event.key === 'Escape' && dropdownVisible) {
                        event.preventDefault();
                        closeList();
                    } else if (
                        !dropdownVisible &&
                        event.key.length === 1 &&
                        !event.ctrlKey &&
                        !event.metaKey &&
                        !event.altKey
                    ) {
                        // Typing again after Enter starts a new search rather than appending to the selection.
                        event.currentTarget.select();
                    }
                }}
            />
            {dropdownVisible && (
                <ul
                    id={listId}
                    role="listbox"
                    aria-label={label}
                    className="z-10 absolute w-full bg-white border border-gray-300 rounded mt-1 max-h-40 overflow-auto"
                >
                    {matches.length === 0 && (
                        <li role="presentation" className="p-2">
                            No matching devices
                        </li>
                    )}
                    {matches.map((item, i) => (
                        <li
                            key={item}
                            role="option"
                            id={`${listId}-${i}`}
                            aria-selected={value === item}
                            ref={i === index ? activeOption : undefined}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => choose(item)}
                            className={`p-2 cursor-pointer hover:bg-gray-200 ${i === index ? 'bg-gray-200' : ''}`}
                        >
                            {item}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
