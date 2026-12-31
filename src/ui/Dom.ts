/** Writes to the page only what has changed, so an idle frame touches nothing and a real change can be seen. */
export class Dom
{
    private constructor() {}

    /** An element that the page must have. */
    public static Find<T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T
    {
        const found = root.querySelector<T>(selector);
        if (!found) throw new Error('The page has no ' + selector);
        return found;
    }

    public static Make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K]
    {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text) element.textContent = text;
        return element;
    }

    public static Text(node: Element, value: string): void
    {
        if (node.textContent !== value) node.textContent = value;
    }

    /** `null` removes the attribute. */
    public static Attribute(node: Element, name: string, value: string | null): void
    {
        if (node.getAttribute(name) === value) return;
        if (value === null) node.removeAttribute(name);
        else node.setAttribute(name, value);
    }

    public static Title(node: HTMLElement, value: string): void
    {
        if (node.title !== value) node.title = value;
    }

    public static Hidden(node: HTMLElement, hidden: boolean): void
    {
        if (node.hidden !== hidden) node.hidden = hidden;
    }

    public static Class(node: Element, name: string, on: boolean): void
    {
        if (node.classList.contains(name) !== on) node.classList.toggle(name, on);
    }

    /** A list keeps its children while their number stays the same. */
    public static Count(list: HTMLElement, count: number, create: () => HTMLElement): void
    {
        while (list.childElementCount > count) list.lastElementChild!.remove();
        while (list.childElementCount < count) list.append(create());
    }
}
