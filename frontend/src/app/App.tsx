import './App.css';
import '@blueskyproject/tiled/style.css';

import { FinchConfigProvider } from './FinchConfigProvider';
import TiledDataPage from './pages/TiledDataPage';
import TiledPlotMakerPage from './pages/TiledPlotMakerPage';
import HeatmapPage from './pages/HeatmapPage';
import Documentation from './pages/Documentation';

import FinchAppLayout from '@/components/FinchAppLayout/FinchAppLayout';

import { RouteItem } from '@/types/navigationRouterTypes';

import { ChartLine, Table, ChartScatter, Question } from '@phosphor-icons/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Navigate } from 'react-router';
const queryClient = new QueryClient();

function App() {
    const routes: RouteItem[] = [
        {
            element: <Navigate to="/tiled-data" replace />,
            path: '/',
            label: 'SMI',
            icon: <Table size={32} />,
        },
        {
            element: <TiledDataPage />,
            path: '/tiled-data',
            label: 'Data',
            icon: <Table size={32} />,
            isBackgroundTransparent: true,
        },
        {
            element: <TiledPlotMakerPage />,
            path: '/tiled-plot-maker',
            label: 'Plot Maker',
            icon: <ChartLine size={32} />,
            isBackgroundTransparent: true,
        },
        {
            element: <HeatmapPage />,
            path: '/heatmap',
            label: 'Heatmap',
            icon: <ChartScatter size={32} />,
            isBackgroundTransparent: true,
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
                ophydApiUrl: import.meta.env.VITE_OPHYD_API_URL,
                qServerApiUrl: import.meta.env.VITE_QSERVER_API_URL,
                finchApiUrl: import.meta.env.VITE_FINCH_API_URL,
            }}
        >
            <QueryClientProvider client={queryClient}>
                <FinchAppLayout
                    routes={routes}
                    headerTitle="SMI Finch Vibes"
                    headerLogoUrl={'/images/bnlLogoCube.png'}
                    className="smi-app"
                    classNameHeader="smi-header"
                    classNameHeaderTitle="smi-title"
                    classNameHeaderPageTitle="smi-page-title"
                    classNameSidebar="smi-sidebar"
                    classNameSidebarActiveLink="smi-nav-active"
                    classNameSidebarInactiveLink="smi-nav-link"
                    classNameMainContent="smi-content"
                />
            </QueryClientProvider>
        </FinchConfigProvider>
    );
}

export default App;
