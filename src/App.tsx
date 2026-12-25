import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './lib/auth';
import { AuthModal } from './components/AuthModal';
import { Layout } from './components/Layout';
import { HomePage } from './pages/HomePage';
import { ScanPage } from './pages/ScanPage';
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
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/scan" element={<ScanPage />} />
          <Route
            path="/overview"
            element={
              <Layout>
                <OverviewPage />
              </Layout>
            }
          />
          <Route
            path="/surveys/new"
            element={
              <Layout>
                <SurveyStudioPage />
              </Layout>
            }
          />
          <Route
            path="/map"
            element={
              <Layout>
                <MapPage />
              </Layout>
            }
          />
          <Route
            path="/inventory"
            element={
              <Layout>
                <InventoryPage />
              </Layout>
            }
          />
          <Route
            path="/defects"
            element={
              <Layout>
                <DefectsPage />
              </Layout>
            }
          />
          <Route
            path="/assets"
            element={
              <Layout>
                <AssetsPage />
              </Layout>
            }
          />
          <Route
            path="/exports"
            element={
              <Layout>
                <ExportsPage />
              </Layout>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <AuthModal />
      </BrowserRouter>
    </AuthProvider>
  );
}
