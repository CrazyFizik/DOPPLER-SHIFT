/** The colour of a lit key when it is not the green of "on". Values are the `data-lamp` attribute of the style sheet. */
export enum eKeyLamp
{
    /** Reloading, waiting or only half on. */
    Busy = 'busy',
    /** The unit behind the key has failed. */
    Fail = 'fail',
}

/** The stations of the bridge. Values are the ids of their panels in the page. */
export enum eBridgeStation
{
    Navigation = 'station-navigation',
    Weapon = 'station-weapon',
    Engineering = 'station-engineering',
    Communication = 'station-communication',
    Map = 'station-astrogation',
}
