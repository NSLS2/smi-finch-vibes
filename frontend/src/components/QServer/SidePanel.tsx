import { tailwindIcons, customIcons } from '../../assets/icons';
import pausedRunningIcon from './images/pausedRunningIcon.png';
import sleepingIcon from './images/sleepingManIcon.png';
import './styles/qserver.css';
import './RunningIcon.css';
import React, { Fragment, Children } from 'react';
import { HistoryItem, QueueItem } from '@/api/qServer';
type SidePanelProps = {
    selectPanel?: (name: 'Queue' | 'RunEngine' | 'History') => void;
    selectedPanel?: string;
    queueData: QueueItem[];
    queueHistoryData: HistoryItem[];
    handleSidepanelExpandClick: (isExpanded: boolean) => void;
    isSidepanelExpanded: boolean;
    runEngineState?: string | null;
    children: React.ReactNode;
};
export default function SidePanel({
    selectPanel,
    selectedPanel,
    queueData = [],
    queueHistoryData = [],
    handleSidepanelExpandClick = () => {},
    isSidepanelExpanded = false,
    runEngineState,
    children,
}: SidePanelProps) {
    const childrenArray = Children.toArray(children);
    function heading(name: 'Queue' | 'RunEngine' | 'History', label: string = name) {
        const style = 'text-xl font-semibold text-center text-sky-950';
        return selectPanel ? <button type="button" className={style} aria-pressed={selectedPanel === name}
            onClick={event => { event.stopPropagation(); selectPanel(name); }}>{label}</button>
            : <p className={style}>{label}</p>;
    }

    const BlurryBar = () => {
        return (
            <Fragment>
                <div className="blur-sm z-10 absolute bg-slate-200/75 -bottom-2 w-11/12 h-2"></div>
                <div className=" blur-sm z-10 absolute bg-slate-200/90 -bottom-1 w-11/12 h-1"></div>
                <div className=" blur-sm z-10 absolute bg-slate-200 bottom-0 w-11/12 h-1"></div>
            </Fragment>
        );
    };

    return (
        <aside className="w-full h-full flex flex-col">
            {/* Upper Half - Variable Height*/}
            <div className="flex flex-col h-[calc(100%-4rem)] overflow-y-auto pt-2 w-full" onClick={() => selectPanel?.('Queue')}>
                <span className="flex justify-center items-center relative">
                    <span className="absolute left-2 flex items-center">
                        <div className="aspect-square w-8 mr-1 fill-slate-600">
                            {customIcons.rectangles}
                        </div>
                        <p className="text-slate-600">{queueData.length}</p>
                    </span>
                    {heading('Queue')}
                    <div
                        className="aspect-square h-8 hover:cursor-pointer hover:text-sky-800 absolute right-2 -top-1"
                        onClick={event => { event.stopPropagation(); handleSidepanelExpandClick(isSidepanelExpanded); }}
                    >
                        {isSidepanelExpanded
                            ? tailwindIcons.arrowsPointingIn
                            : tailwindIcons.arrowsPointingOut}
                    </div>
                    <BlurryBar />
                </span>
                <div className="flex-grow overflow-auto scrollbar-always-visible pt-2 mx-1">
                    {childrenArray[0] ? childrenArray[0] : null}
                </div>
            </div>

            {/* Middle - Fixed Height */}
            <div className=" h-44 flex-shrink-0 flex flex-col justify-between items-center" onClick={() => selectPanel?.('RunEngine')}>
                <div className="bg-slate-600/50 h-1 w-3/5"></div>
                <div className="w-full flex flex-col items-center">
                    <span className="flex justify-center items-center relative w-full">
                        <span className="absolute left-2 flex">
                            <div className="aspect-square w-10 fill-slate-600">
                                {runEngineState === 'running' ? (
                                    <div className="running-icon"></div>
                                ) : runEngineState === 'paused' ? (
                                    <img
                                        src={pausedRunningIcon}
                                        alt="Paused Icon"
                                        className="w-8 h-auto opacity-70 animate-pulse"
                                    />
                                ) : runEngineState === null ? (
                                    <img
                                        src={sleepingIcon}
                                        alt="Idle Icon"
                                        className="w-12 h-auto opacity-70"
                                    />
                                ) : (
                                    customIcons.waitingRoom
                                )}
                            </div>
                        </span>
                        {heading('RunEngine', 'Run Engine')}
                    </span>
                    <div className="max-w-72 flex justify-center w-full items-center">
                        {childrenArray[1] ? childrenArray[1] : null}
                    </div>
                </div>
                <div className="bg-slate-600/50 h-1 w-3/5"></div>
            </div>

            {/* Lower Half - Variable Height*/}
            <div className="flex flex-col h-[calc(100%-4rem)] overflow-y-auto pt-4" onClick={() => selectPanel?.('History')}>
                <span className="flex justify-center items-center relative">
                    <span className="absolute left-2 flex items-center">
                        <div className="aspect-square w-8 mr-1 fill-slate-600">
                            {customIcons.rectangles}
                        </div>
                        <p className="text-slate-600">{queueHistoryData.length}</p>
                    </span>
                    {heading('History')}
                    <BlurryBar />
                </span>
                {childrenArray[2] ? childrenArray[2] : null}
            </div>
        </aside>
    );
}
