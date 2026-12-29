import { Route, Routes } from 'react-router-dom'
import { AppShell } from './components/AppShell'
import { ApiEvents, RequireAdmin, RequireAuth } from './auth/Guards'
import { PageTitle } from './lib/pageTitle'
import { LoginPage } from './pages/LoginPage'
import { ChangePasswordPage } from './pages/ChangePasswordPage'
import { DashboardPage } from './pages/DashboardPage'
import { CustomersPage } from './pages/CustomersPage'
import { CustomerDetailPage } from './pages/CustomerDetailPage'
import { DepartmentsPage } from './pages/DepartmentsPage'
import { DepartmentPage } from './pages/DepartmentPage'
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
import { ElectricityBillPage } from './pages/ElectricityBillPage'
import { ElectricityBillsPage } from './pages/ElectricityBillsPage'
import { RemindersPage } from './pages/RemindersPage'
import { NotificationsPage } from './pages/NotificationsPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { UsersPage } from './pages/UsersPage'
import { ServicesPage } from './pages/ServicesPage'
import { ServiceTypesPage } from './pages/ServiceTypesPage'
import { ServiceDetailPage } from './pages/ServiceDetailPage'
import { AuditLogPage } from './pages/AuditLogPage'
import { BackgroundPage } from './pages/BackgroundPage'
import { SettingsPage } from './pages/SettingsPage'
import { LeaderboardPage } from './pages/LeaderboardPage'
import { EmployeesPage } from './pages/EmployeesPage'
import { EmployeePage, MyProgressPage } from './pages/EmployeePage'

export function AppRoutes() {
  return (
    <>
      <ApiEvents />
      <PageTitle />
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
            <Route path="departments" element={<DepartmentsPage />} />
            <Route path="departments/:id" element={<DepartmentPage />} />
            <Route path="departments/:id/services/:serviceId" element={<ServiceTypesPage />} />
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
            <Route path="electricity-bills" element={<ElectricityBillsPage />} />
            <Route path="electricity-bills/:id" element={<ElectricityBillPage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="leaderboard" element={<LeaderboardPage />} />
            <Route path="leaderboard/me" element={<MyProgressPage />} />
            <Route element={<RequireAdmin />}>
              <Route path="services" element={<ServicesPage />} />
              <Route path="services/:id" element={<ServiceDetailPage />} />
              <Route path="employees" element={<EmployeesPage />} />
              <Route path="employees/:id" element={<EmployeePage />} />
              <Route path="users" element={<UsersPage />} />
              <Route path="audit-log" element={<AuditLogPage />} />
              <Route path="background" element={<BackgroundPage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </>
  )
}
