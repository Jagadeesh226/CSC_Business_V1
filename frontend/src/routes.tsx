import { Route, Routes } from 'react-router-dom'
import { AppShell } from './components/AppShell'
import { Placeholder } from './components/Placeholder'
import { ApiEvents, RequireAdmin, RequireAuth } from './auth/Guards'
import { LoginPage } from './pages/LoginPage'
import { ChangePasswordPage } from './pages/ChangePasswordPage'
import { DashboardPage } from './pages/DashboardPage'
import { CustomersPage } from './pages/CustomersPage'
import { CustomerDetailPage } from './pages/CustomerDetailPage'
import { DocumentsPage } from './pages/DocumentsPage'
import { DocumentReviewPage } from './pages/DocumentReviewPage'
import { JobsPage } from './pages/JobsPage'
import { JobDetailPage } from './pages/JobDetailPage'
import { ReceiptsPage } from './pages/ReceiptsPage'
import { ReceiptDetailPage } from './pages/ReceiptDetailPage'
import { ReportsPage } from './pages/ReportsPage'
import { NewJobPage } from './pages/NewJobPage'
import { VehiclesPage } from './pages/VehiclesPage'
import { VehicleDetailPage } from './pages/VehicleDetailPage'
import { RemindersPage } from './pages/RemindersPage'
import { NotificationsPage } from './pages/NotificationsPage'
import { NotFoundPage } from './pages/NotFoundPage'

const ADMIN_PLACEHOLDERS: { path: string; title: string }[] = [
  { path: 'services', title: 'Services' },
  { path: 'users', title: 'Users' },
  { path: 'audit-log', title: 'Audit log' },
  { path: 'background', title: 'Background work' },
]

export function AppRoutes() {
  return (
    <>
      <ApiEvents />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<RequireAuth allowForcedChange />}>
          <Route path="/change-password" element={<ChangePasswordPage />} />
        </Route>
        <Route element={<RequireAuth />}>
          <Route element={<AppShell />}>
            <Route index element={<DashboardPage />} />
            <Route path="customers" element={<CustomersPage />} />
            <Route path="customers/:id" element={<CustomerDetailPage />} />
            <Route path="documents" element={<DocumentsPage />} />
            <Route path="documents/:id" element={<DocumentReviewPage />} />
            <Route path="jobs" element={<JobsPage />} />
            <Route path="jobs/new" element={<NewJobPage />} />
            <Route path="jobs/:id" element={<JobDetailPage />} />
            <Route path="receipts" element={<ReceiptsPage />} />
            <Route path="receipts/:id" element={<ReceiptDetailPage />} />
            <Route path="vehicles" element={<VehiclesPage />} />
            <Route path="vehicles/:id" element={<VehicleDetailPage />} />
            <Route path="reminders" element={<RemindersPage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route element={<RequireAdmin />}>
              {ADMIN_PLACEHOLDERS.map((p) => (
                <Route key={p.path} path={p.path} element={<Placeholder title={p.title} />} />
              ))}
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </>
  )
}
