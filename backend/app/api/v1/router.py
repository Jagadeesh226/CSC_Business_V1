from fastapi import APIRouter

from app.api.v1.routes import (
    auth,
    catalogue,
    challans,
    costs,
    customers,
    dashboard,
    document_reads,
    documents,
    dues,
    electricity_bills,
    exports,
    fees,
    jobs,
    payments,
    performance,
    queues,
    receipts,
    reminders,
    reports,
    settings,
    tasks,
    users,
    vehicle_intake,
    vehicles,
)

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(jobs.router)
api_router.include_router(fees.router)
api_router.include_router(customers.router)
api_router.include_router(dues.router)
api_router.include_router(catalogue.router)
api_router.include_router(documents.router)
api_router.include_router(document_reads.router)
api_router.include_router(tasks.router)
api_router.include_router(queues.router)
api_router.include_router(dashboard.router)
api_router.include_router(performance.router)
api_router.include_router(payments.router)
api_router.include_router(receipts.router)
api_router.include_router(reports.router)
api_router.include_router(costs.router)
api_router.include_router(settings.router)
api_router.include_router(exports.router)
api_router.include_router(vehicles.router)
api_router.include_router(challans.router)
api_router.include_router(vehicle_intake.router)
api_router.include_router(electricity_bills.router)
api_router.include_router(reminders.router)
