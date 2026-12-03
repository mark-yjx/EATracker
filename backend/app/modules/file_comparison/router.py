from fastapi import APIRouter, Depends

from app.core.dependencies import get_operations_principal
from app.modules.file_comparison import matching, parsing
from app.modules.file_comparison.schemas import Compare, Comparison, Inspection, Upload

router = APIRouter(
    prefix="/api/file-comparison",
    tags=["Cross-file comparison"],
    dependencies=[Depends(get_operations_principal)],
)


@router.post("/inspect", response_model=Inspection)
def inspect(data: Upload) -> Inspection:
    return parsing.inspect(data)


@router.post("/compare", response_model=Comparison)
def compare(data: Compare) -> Comparison:
    return matching.compare(data)
