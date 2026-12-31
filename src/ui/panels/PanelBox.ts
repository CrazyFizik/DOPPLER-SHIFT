import { Dom } from '../Dom';

/** Builds the frame that every box of the bridge shares: a border, a heading and room at the right of the heading. */
export class PanelBox
{
    private constructor() {}

    /** `name` is the `data-box` of the style sheet. No two boxes share one. */
    public static Create(name: string, title: string, className = ''): { Box: HTMLElement; Heading: HTMLElement }
    {
        const box = Dom.Make('section', ('instrument ' + className).trim());
        box.dataset.box = name;
        const heading = Dom.Make('h2', 'section', title);
        heading.id = 'box-' + name;
        box.setAttribute('aria-labelledby', heading.id);
        box.append(heading);
        return { Box: box, Heading: heading };
    }

    /** A line of the box: a label at the left, its value at the right. Returns the value. */
    public static Row(box: HTMLElement, label: string, tip = ''): HTMLElement
    {
        const row = Dom.Make('div', 'row');
        if (tip) row.title = tip;
        const value = Dom.Make('span');
        row.append(Dom.Make('span', '', label), value);
        box.append(row);
        return value;
    }
}
