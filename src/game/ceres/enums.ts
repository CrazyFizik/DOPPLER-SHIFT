/** Stable station keys in the Ceres chart. */
export enum eCeresPort
{
    Khiva = 0,
    Crown = 1,
    Merv = 2,
    Termez = 3,
    Occator = 4,
    Dawn = 5,
    Haulani = 6,
}

/** Binding assignments on naval and commercial nets. */
export enum eDuty
{
    Depart = 'depart',
    Survey = 'survey',
    Patrol = 'patrol',
    Ambush = 'ambush',
    Guard = 'guard',
    Escort = 'escort',
    Search = 'search',
    Interdict = 'interdict',
    Return = 'return',
    Deliver = 'deliver',
    Recover = 'recover',
    Raid = 'raid',
}

/** Operations carried by the fleet and civil desks. */
export enum eDispatch
{
    Order = 'order',
    Report = 'report',
    Request = 'request',
    Reply = 'reply',
    Notice = 'notice',
    Result = 'result',
}

/** Requests against an existing assignment or waybill. */
export enum eCeresRequest
{
    Nearby = 'nearby',
    Retask = 'retask',
    Withdraw = 'withdraw',
    Support = 'support',
    Verify = 'verify',
}
