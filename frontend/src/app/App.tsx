import './App.css';

import { FinchConfigProvider } from './FinchConfigProvider';
import TiledDataPage from './pages/TiledDataPage';
import TiledPlotMakerPage from './pages/TiledPlotMakerPage';
import HeatmapPage from './pages/HeatmapPage';
import Documentation from './pages/Documentation';
import TiledSessionBoundary from './TiledSessionBoundary';

import { FinchAppLayout, type RouteItem } from '@blueskyproject/finch';

import { ChartLine, Table, ChartScatter, Question } from '@phosphor-icons/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
const queryClient = new QueryClient();

function App() {
    const routes: RouteItem[] = [
        {
            element: <TiledDataPage />, 
            path: '/tiled-data', 
            label: 'Data', 
            icon: <Table size={32} />,
            isBackgroundTransparent: true
        },
        {element: <TiledPlotMakerPage />, 
            path: '/tiled-plot-maker', 
            label: 'Plot Maker',
             icon: <ChartLine size={32} />,
             isBackgroundTransparent: true
            },
        {
            element: <HeatmapPage />,
            path: '/heatmap',
            label: 'Heatmap',
            icon: <ChartScatter size={32} />,
            isBackgroundTransparent: true
        },
        {
            element: <Documentation />,
            path: '/documentation',
            label: 'Help',
            icon: <Question size={32} />,
        },
    ];
    return (
        <FinchConfigProvider
            config={{
                tiledApiUrl: import.meta.env.VITE_TILED_API_URL,
                tiledApiKey: import.meta.env.VITE_API_TILED_API_KEY,
                ophydApiUrl: import.meta.env.VITE_OPHYD_API_URL,
                qServerApiUrl: import.meta.env.VITE_QSERVER_API_URL,
                qServerApiKey: import.meta.env.VITE_QSERVER_API_KEY,
                finchApiUrl: import.meta.env.VITE_FINCH_API_URL,
            }}
        >
            <QueryClientProvider client={queryClient}>
                <TiledSessionBoundary>
                    <FinchAppLayout
                        routes={routes}
                        showPageTitle={false}
                        headerTitle="SMI Finch Vibes"
                        headerLogoUrl={'/images/bnlLogoCube.png'}
                    />
                </TiledSessionBoundary>
            </QueryClientProvider>
        </FinchConfigProvider>
    );
}

export default App;
