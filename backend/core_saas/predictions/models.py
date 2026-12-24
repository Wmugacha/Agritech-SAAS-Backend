import logging
import uuid

from django.conf import settings
from django.db import models
from django.utils.translation import gettext_lazy as _

from farms.models import Field
from organizations.models import Organization

logger = logging.getLogger(__name__)

class SoilAnalysisJob(models.Model):
    class Status(models.TextChoices):
        PENDING = 'PENDING', _('Pending')
        RUNNING = 'RUNNING', _('Running')
        SUCCESS = 'SUCCESS', _('Success')
        FAILED = 'FAILED', _('Failed')

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    
    # Ownership
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE, related_name='analysis_jobs')
    requested_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    field = models.ForeignKey(Field, on_delete=models.SET_NULL, null=True, blank=True, related_name='soil_tests')
    
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING, db_index=True)
    
    # Scientific Data
    spectra_file = models.FileField(
        upload_to='spectra_uploads/%Y/%m/', 
        blank=True, 
        null=True,
        help_text="Original CSV file uploaded by the user."
    )

    spectra = models.JSONField(blank=True, null=True, help_text="Array of spectral absorbance values")
    
    # The output from the ML model
    predicted_properties = models.JSONField(null=True, blank=True)
    
    error_message = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    model_version = models.CharField(
        max_length=50, 
        blank=True, 
        help_text="The version of the ML model used for this prediction (e.g., 'v1.0.2')"
    )
    
    # To track if this job counted towards the client quota
    is_billable = models.BooleanField(default=True)

    class Meta:
        indexes = [
            # The job list shows an organization's newest jobs first. With this index Postgres
            # reads just the first page of rows in order, instead of sorting all of the org's jobs.
            # It also serves the "this month" filters on the dashboard and the quota check.
            models.Index(fields=["organization", "-created_at"], name="job_org_created_idx"),
        ]

    def __str__(self):
        return f"Job {self.id} - {self.status}"
