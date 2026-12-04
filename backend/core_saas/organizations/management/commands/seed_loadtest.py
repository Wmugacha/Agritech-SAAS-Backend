import os
import random
from contextlib import contextmanager
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from farms.models import Farm, Field
from organizations.models import Membership, Organization
from predictions.models import SoilAnalysisJob
from subscriptions.models import Subscription

User = get_user_model()

EMAIL_TEMPLATE = "loadtest_{}@agritech-saas.internal"


@contextmanager
def keep_given_timestamps(model):
    """
    created_at/updated_at use auto_now_add/auto_now, which overwrite any value we pass,
    even in bulk_create. Switch that off while seeding so jobs can be spread over a year.
    """
    fields = [f for f in model._meta.concrete_fields if getattr(f, "auto_now", False) or getattr(f, "auto_now_add", False)]
    saved = [(f, f.auto_now, f.auto_now_add) for f in fields]
    for f in fields:
        f.auto_now = f.auto_now_add = False
    try:
        yield
    finally:
        for f, auto_now, auto_now_add in saved:
            f.auto_now, f.auto_now_add = auto_now, auto_now_add


class Command(BaseCommand):
    help = (
        "Seeds load-test tenants: PRO organizations with a login-able OWNER, farms, fields and a year of "
        "prediction jobs. For throwaway load-test databases only, never production."
    )

    def add_arguments(self, parser):
        parser.add_argument("--orgs", type=int, default=10, help="Load-test organizations (one login each)")
        parser.add_argument("--jobs-per-org", type=int, default=20000, help="Prediction jobs per organization")
        parser.add_argument("--this-month", type=int, default=300,
                            help="How many of those jobs fall in the current month (PRO allows 1000/month)")
        parser.add_argument("--farms-per-org", type=int, default=50)
        parser.add_argument("--batch-size", type=int, default=5000)

    def handle(self, *args, **opts):
        password = os.getenv("LOADTEST_PASSWORD")
        if not password:
            raise CommandError("Set LOADTEST_PASSWORD (the k6 scripts log in with it).")
        if opts["this_month"] > opts["jobs_per_org"]:
            raise CommandError("--this-month can't be larger than --jobs-per-org")

        now = timezone.now()
        month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        password_hash = make_password(password)  # hash once; hashing per user would take minutes
        crops = [c[0] for c in Field.CropType.choices]
        # Mostly finished jobs, like a real cooperative's history
        statuses = (
            [SoilAnalysisJob.Status.SUCCESS] * 85
            + [SoilAnalysisJob.Status.FAILED] * 5
            + [SoilAnalysisJob.Status.PENDING] * 5
            + [SoilAnalysisJob.Status.RUNNING] * 5
        )

        for i in range(1, opts["orgs"] + 1):
            email = EMAIL_TEMPLATE.format(i)
            if User.objects.filter(email=email).exists():
                self.stdout.write(f"{email} already exists, skipping")
                continue

            with transaction.atomic():
                user = User.objects.create(email=email, password=password_hash, is_active=True)
                org = Organization.objects.create(name=f"Load Test Coop {i}")  # signal adds a FREE subscription
                Subscription.objects.filter(organization=org).update(plan=Subscription.PlanType.PRO)
                Membership.objects.create(user=user, organization=org, role=Membership.OWNER)

                farms = Farm.objects.bulk_create([
                    Farm(organization=org, owner=user, name=f"Farm {n}", location="Nakuru",
                         total_area_hectares=round(random.uniform(2, 50), 2))
                    for n in range(opts["farms_per_org"])
                ])
                fields = Field.objects.bulk_create([
                    Field(farm=farm, name=f"Block {b}", crop_type=random.choice(crops),
                          area_hectares=round(random.uniform(0.5, 2), 2))
                    for farm in farms for b in range(3)
                ])

            older = opts["jobs_per_org"] - opts["this_month"]
            jobs = []
            for n in range(opts["jobs_per_org"]):
                if n < opts["this_month"]:
                    created = month_start + (now - month_start) * random.random()
                else:
                    created = month_start - timedelta(days=365 * random.random())
                status = random.choice(statuses)
                done = status == SoilAnalysisJob.Status.SUCCESS
                jobs.append(SoilAnalysisJob(
                    organization=org,
                    requested_by=user,
                    field=random.choice(fields),
                    status=status,
                    predicted_properties={"SOM": round(random.uniform(1.0, 6.0), 3)} if done else None,
                    model_version="v1.0.0",
                    is_billable=status != SoilAnalysisJob.Status.FAILED,
                    created_at=created,
                    updated_at=created,
                ))
                if len(jobs) >= opts["batch_size"]:
                    self._insert(jobs, opts["batch_size"])
                    jobs = []
            self._insert(jobs, opts["batch_size"])

            self.stdout.write(self.style.SUCCESS(
                f"{email}: {len(fields)} fields, {opts['jobs_per_org']:,} jobs "
                f"({opts['this_month']} this month, {older:,} older)"
            ))

    @staticmethod
    def _insert(jobs, batch_size):
        if jobs:
            with keep_given_timestamps(SoilAnalysisJob):
                SoilAnalysisJob.objects.bulk_create(jobs, batch_size=batch_size)
