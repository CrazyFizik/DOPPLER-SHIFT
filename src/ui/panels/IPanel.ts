/** One titled box of the bridge. It draws the model it is given and asks nobody else. */
export interface IPanel<TModel>
{
    readonly Box: HTMLElement;
    Update(model: TModel): void;
}
