import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './lib/auth';
import { Layout } from './components/Layout';
import { OverviewPage } from './pages/OverviewPage';
import { SurveyStudioPage } from './pages/SurveyStudioPage';
import { MapPage } from './pages/MapPage';
import { InventoryPage } from './pages/InventoryPage';
import { DefectsPage } from './pages/DefectsPage';
import { AssetsPage } from './pages/AssetsPage';
import { ExportsPage } from './pages/ExportsPage';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Layout>
          <Routes>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/surveys/new" element={<SurveyStudioPage />} />
            <Route path="/map" element={<MapPage />} />
            <Route path="/inventory" element={<InventoryPage />} />
            <Route path="/defects" element={<DefectsPage />} />
            <Route path="/assets" element={<AssetsPage />} />
            <Route path="/exports" element={<ExportsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Layout>
      </BrowserRouter>
    </AuthProvider>
  );
}
