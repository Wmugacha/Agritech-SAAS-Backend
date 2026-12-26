import logging

from rest_framework import serializers

from farms.models import Field
from organizations.fields import OrgScopedPrimaryKeyRelatedField

from .models import SoilAnalysisJob

logger = logging.getLogger(__name__)

class SoilAnalysisJobListSerializer(serializers.ModelSerializer):
    """
    Lightweight serializer for listing prediction jobs.
    Omits massive raw spectral arrays to maintain fast query response times.
    """
    status = serializers.ReadOnlyField()
    predicted_properties = serializers.ReadOnlyField()
    error_message = serializers.ReadOnlyField()
    model_version = serializers.ReadOnlyField()
    is_billable = serializers.ReadOnlyField()

    class Meta:
        model = SoilAnalysisJob
        fields = [
            'id', 'field', 'status', 'predicted_properties',
            'error_message', 'model_version', 'is_billable', 'created_at'
        ]


class SoilAnalysisJobSerializer(serializers.ModelSerializer):
    field = OrgScopedPrimaryKeyRelatedField(
        queryset=Field.objects.all(), org_lookup="farm__organization", required=False, allow_null=True
    )
    status = serializers.ReadOnlyField()
    predicted_properties = serializers.ReadOnlyField()
    error_message = serializers.ReadOnlyField()
    model_version = serializers.ReadOnlyField()
    is_billable = serializers.ReadOnlyField()

    spectra_file = serializers.FileField(required=False, allow_null=True)
    # Input only. A 100-sample CSV becomes 238,000 numbers (about 2 MB of JSON), and sending that
    # back in every response made uploads slow for no benefit: the client already has the data.
    spectra = serializers.JSONField(required=False, allow_null=True, write_only=True)

    class Meta:
        model = SoilAnalysisJob
        fields = [
            'id', 'field', 'status', 'spectra', 'spectra_file',
            'predicted_properties', 'error_message', 'model_version',
            'is_billable', 'created_at'
        ]

    def validate(self, data):
        spectra_list = data.get('spectra')
        spectra_file = data.get('spectra_file')

        if not spectra_list and not spectra_file:
            raise serializers.ValidationError("You must provide either 'spectra' JSON array or a 'spectra_file' CSV.")

        return data